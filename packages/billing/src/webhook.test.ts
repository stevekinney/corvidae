/** The webhook route: what it takes to be Stripe's, and what an event makes billing do. */

import { quietFor, waitUntil, yieldEventLoopTurn } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, jest, test } from 'bun:test';
import { Stripe } from 'stripe';
import {
  createShop,
  DAY,
  requestOf,
  SECRET_KEY,
  shopCatalog,
  stripeFailure,
  watched,
  WEBHOOK_SECRET,
  type Fetch,
  type Shop,
} from './billing.test-support.ts';
import { createBilling } from './billing.ts';
import { destination, get, ORIGIN, outcome, press, sessionWatch } from './checkout.test-support.ts';
import { webhookEventTypes } from './index.ts';

const stripe = new Stripe(SECRET_KEY);

interface Signing {
  secret?: string;
  /** When it was signed, in seconds, which Stripe's check compares with the real time. */
  at?: number;
}

const signed = async (
  payload: string,
  { secret = WEBHOOK_SECRET, at = Math.floor(Date.now() / 1000) }: Signing = {},
) => stripe.webhooks.generateTestHeaderStringAsync({ payload, secret, timestamp: at });

/** A thin event about an object, as an event destination sends it. */
const thin = (type: string, id: string) =>
  JSON.stringify({
    id: 'evt_1',
    object: 'v2.core.event',
    type,
    created: '2027-01-01T00:00:00.000Z',
    related_object: { id, type: type.split('.')[1], url: `/v1/objects/${id}` },
  });

const webhook = (
  body: string | Uint8Array | ReadableStream<Uint8Array>,
  headers: Record<string, string>,
) =>
  new Request(`${ORIGIN}/billing/webhook`, {
    method: 'POST',
    headers,
    body: body as BodyInit,
  });

async function deliver(shop: Shop, payload: string, billing = shop.billing): Promise<number> {
  const headers = { 'stripe-signature': await signed(payload) };
  const response = await billing.fetch(webhook(payload, headers));
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.body).toBeNull();
  return response.status;
}

const send = (shop: Shop, type: string, id: string, billing?: Shop['billing']) =>
  deliver(shop, thin(`v1.${type}`, id), billing);

const codes = (shop: Shop) => shop.errors.map(({ code }) => code);

// A test that times out never reaches its own restore, and fake timers left on fail those after it.
afterEach(() => void jest.useRealTimers());

describe('the webhook secret', () => {
  test.each(['', 'sk_test_1', 'whsec', undefined])('has to be one, not %p', async (secret) => {
    const shop = await createShop();
    expect(() =>
      createBilling({
        catalog: shopCatalog('shop'),
        storage: shop.storage,
        origin: ORIGIN,
        account: () => null,
        stripe: { secretKey: SECRET_KEY, webhookSecret: secret! },
      }),
    ).toThrow('whsec_');
  });
});

describe('the signature', () => {
  const payload = thin('v1.invoice.paid', 'in_1');

  async function statusOf(shop: Shop, body: string | Uint8Array, header?: string) {
    const headers: Record<string, string> =
      header === undefined ? {} : { 'stripe-signature': header };
    const { status } = await shop.billing.fetch(webhook(body, headers));
    return status;
  }

  test('missing gets 400', async () => {
    const shop = await createShop();
    const asked = shop.standIn.requests.length;
    expect(await statusOf(shop, payload)).toBe(400);
    expect(shop.standIn.requests).toHaveLength(asked);
  });

  /** A body that gives nothing until it is asked, and then never gives anything. */
  function stalled() {
    const asked = Promise.withResolvers<void>();
    const seen = { pulled: false, cancelled: false, asked: asked.promise };
    const body = new ReadableStream<Uint8Array>(
      {
        pull() {
          seen.pulled = true;
          asked.resolve();
        },
        cancel() {
          seen.cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    return { body, seen };
  }

  test('missing gets 400 before the body is read', async () => {
    const shop = await createShop();
    const { body, seen } = stalled();
    const response = await shop.billing.fetch(webhook(body, {}));
    expect(response.status).toBe(400);
    expect(seen.pulled).toBe(false);
  });

  test('of a body that stops arriving gets 408 after 10 seconds', async () => {
    const shop = await createShop();
    const { body, seen } = stalled();
    jest.useFakeTimers();
    try {
      let status: number | undefined;
      const answered = shop.billing
        .fetch(webhook(body, { 'stripe-signature': 't=1,v1=a' }))
        .then((response) => (status = response.status));
      await seen.asked;
      jest.advanceTimersByTime(9999);
      expect(status).toBeUndefined();
      jest.advanceTimersByTime(1);
      expect(await answered).toBe(408);
      expect(seen.cancelled).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  test('of another secret, or not one at all, gets 400', async () => {
    const shop = await createShop();
    expect(await statusOf(shop, payload, await signed(payload, { secret: 'whsec_other' }))).toBe(
      400,
    );
    expect(await statusOf(shop, payload, 'nonsense')).toBe(400);
  });

  test('more than 300 seconds old gets 400', async () => {
    const shop = await createShop();
    const now = Math.floor(Date.now() / 1000);
    expect(await statusOf(shop, payload, await signed(payload, { at: now - 302 }))).toBe(400);
    expect(await statusOf(shop, payload, await signed(payload, { at: now - 60 }))).toBe(200);
  });

  test('of a body that was changed gets 400', async () => {
    const shop = await createShop();
    const header = await signed(payload);
    for (const body of [
      payload.replace('in_1', 'in_2'),
      `${payload} `,
      `\ufeff${payload}`,
      new Uint8Array([...new TextEncoder().encode(payload), 0xff]),
    ]) {
      expect(await statusOf(shop, body, header)).toBe(400);
    }
  });

  test('over a body of more than 256 KiB is not read to its end, and gets 413', async () => {
    const shop = await createShop();
    let pulled = 0;
    let cancelled = false;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(64 * 1024));
      },
      cancel() {
        cancelled = true;
      },
    });
    const response = await shop.billing.fetch(webhook(endless, { 'stripe-signature': 't=1,v1=a' }));
    expect(response.status).toBe(413);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(10);
  });
});

describe('a body declared too long', () => {
  test.each([
    ['never settles', () => new Promise<void>(() => {})],
    ['rejects', () => Promise.reject(new Error('gone'))],
  ])('gets 413 when its cancel %s', async (_what, cancel) => {
    const shop = await createShop();
    const body = new ReadableStream<Uint8Array>({ cancel }, { highWaterMark: 0 });
    const headers = { 'stripe-signature': 't=1,v1=a', 'content-length': '999999' };
    const request = webhook(body, headers);
    expect(request.headers.get('content-length')).toBe('999999');
    const response = await shop.billing.fetch(request);
    expect(response.status).toBe(413);
  });
});

describe('an event', () => {
  test('that is not a thin one gets 400 and is reported', async () => {
    const shop = await createShop();
    const asked = shop.standIn.requests.length;
    for (const payload of [
      JSON.stringify({ id: 'evt_1', object: 'event', type: 'charge.succeeded' }),
      'not json',
      'null',
    ]) {
      expect(await deliver(shop, payload)).toBe(400);
    }
    expect(codes(shop)).toEqual(Array(3).fill('webhook-misconfigured'));
    expect(shop.standIn.requests).toHaveLength(asked);
  });

  test.each([
    ['of an unknown type', 'product.created', 'prod_1'],
    ['about a customer that is gone', 'customer.deleted', 'cus_999'],
    ['with an id that is none', 'charge.succeeded', 'ch_1/refund'],
  ])('%s gets 200 and changes nothing', async (_what, type, id) => {
    const shop = await createShop();
    await shop.buy('ada', 'themes.lifetime');
    const before = await shop.record('ada');
    expect(await send(shop, type, id)).toBe(200);
    expect(await shop.record('ada')).toEqual(before);
    expect(codes(shop)).toEqual([]);
  });

  test('about something Stripe does not have gets 200 and is reported', async () => {
    const shop = await createShop();
    expect(await send(shop, 'charge.succeeded', 'ch_999')).toBe(200);
    expect(codes(shop)).toEqual(['webhook-misconfigured']);
  });

  test('for a customer billing did not make gets 200 and changes nothing', async () => {
    const shop = await createShop();
    const customer = await shop.stripe.customers.create({});
    expect(await send(shop, 'customer.deleted', customer.id)).toBe(200);
    expect(await shop.keysUnder(shop.keys.account(''))).toEqual([]);
  });

  test('copies nothing from itself', async () => {
    const shop = await createShop();
    const { charge } = await shop.buy('ada', 'themes.lifetime');
    const event = JSON.parse(thin('v1.charge.refunded', charge)) as Record<string, unknown>;
    const payload = JSON.stringify({ ...event, data: { object: { refunded: true } } });
    expect(await deliver(shop, payload)).toBe(200);
    expect(await shop.billing.has('ada', 'themes')).toBe(true);
  });

  test('repeated, or out of order, leaves the same summary as one in order', async () => {
    const shop = await createShop();
    const bought = await shop.buy('ada', 'pro.monthly');
    expect(await send(shop, 'checkout.session.completed', bought.session)).toBe(200);
    shop.standIn.endSubscription(bought.subscription);
    await send(shop, 'customer.subscription.deleted', bought.subscription);
    const inOrder = await shop.billing.summary('ada');
    await send(shop, 'customer.subscription.created', bought.subscription);
    await send(shop, 'checkout.session.completed', bought.session);
    await send(shop, 'customer.subscription.deleted', bought.subscription);
    expect(await shop.billing.summary('ada')).toEqual(inOrder);
    expect(inOrder.plan).toMatchObject({ status: 'ended' });
  });

  test.each([
    ['reading its object', 'GET /v1/charges/'],
    ['refreshing the account', 'GET /v1/subscriptions'],
  ])('gets 500 when %s fails, so that Stripe sends it again', async (_what, failing) => {
    const shop = await createShop();
    const { charge } = await shop.buy('ada', 'themes.lifetime');
    const { fetch } = watched(shop.standIn);
    let down = true;
    const failingFetch: Fetch = async (input, init) =>
      down && requestOf(input, init).startsWith(failing) ? stripeFailure(500) : fetch(input, init);
    const { billing } = shop.connect({ fetch: failingFetch });
    expect(await send(shop, 'charge.succeeded', charge, billing)).toBe(500);
    expect(codes(shop)).toEqual(['refresh-failed']);
    expect(shop.errors[0]!.message).not.toContain('Failed for');
    down = false;
    expect(await send(shop, 'charge.succeeded', charge, billing)).toBe(200);
    expect(await billing.has('ada', 'themes')).toBe(true);
  });

  test('for one account shares one more refresh with those that arrive during it', async () => {
    const shop = await createShop();
    const { charge } = await shop.buy('ada', 'themes.lifetime');
    let lookups = 0;
    const looked = Promise.withResolvers<void>();
    let refreshes = 0;
    const fetch: Fetch = async (input, init) => {
      const request = requestOf(input, init);
      if (request.startsWith(`GET /v1/charges/${charge}`)) {
        lookups += 1;
        if (lookups === 8) looked.resolve();
      }
      if (request.startsWith('GET /v1/subscriptions')) {
        refreshes += 1;
        // The first refresh is held until all eight have found their account.
        if (refreshes === 1) await looked.promise;
      }
      return shop.standIn.fetch(input, init);
    };
    const { billing } = shop.connect({ fetch });
    const statuses = await Promise.all(
      Array.from({ length: 8 }, () => send(shop, 'charge.succeeded', charge, billing)),
    );
    expect(statuses).toEqual(Array(8).fill(200));
    expect(refreshes).toBeGreaterThan(0);
    expect(refreshes).toBeLessThanOrEqual(2);
    // One that arrives afterwards is read for itself.
    await send(shop, 'charge.succeeded', charge, billing);
    expect(refreshes).toBeLessThanOrEqual(3);
  });
});

describe('what onError is told', () => {
  test('holds no signature, secret, email address or message of Stripe’s', async () => {
    const shop = await createShop();
    const { charge } = await shop.buy('ada', 'themes.lifetime');
    const { fetch } = watched(shop.standIn, () => stripeFailure(500));
    const { billing } = shop.connect({ fetch });
    const payload = thin('v1.charge.succeeded', charge);
    const signature = await signed(payload);
    await billing.fetch(webhook(payload, { 'stripe-signature': signature }));
    await billing.fetch(webhook(payload, { 'stripe-signature': 't=1,v1=forged' }));
    await deliver(shop, '{"object":"event","customer_email":"card@example.com"}', billing);
    expect(codes(shop)).toContain('webhook-misconfigured');
    const told = shop.errors.map(({ message }) => message).join();
    for (const secret of [signature, WEBHOOK_SECRET, '@', 'forged', 'Failed for']) {
      expect(told).not.toContain(secret);
    }
  });
});

describe('the event types', () => {
  test('are exactly these', () => {
    expect(webhookEventTypes.map((type) => type.replace(/^v1\./, ''))).toEqual([
      'checkout.session.completed',
      'checkout.session.async_payment_succeeded',
      'checkout.session.async_payment_failed',
      'customer.subscription.created',
      'customer.subscription.updated',
      'customer.subscription.deleted',
      'customer.subscription.paused',
      'customer.subscription.resumed',
      'customer.deleted',
      'invoice.paid',
      'invoice.payment_failed',
      'charge.succeeded',
      'charge.refunded',
      'charge.dispute.created',
      'charge.dispute.updated',
      'charge.dispute.closed',
    ]);
    expect(webhookEventTypes.every((type) => type.startsWith('v1.'))).toBe(true);
  });

  /** A shop with a press that has been paid for, or not yet. */
  async function pressed(price: string) {
    const shop = await createShop();
    const watch = sessionWatch(shop);
    destination(await press(watch.caller().billing, price));
    return { shop, session: watch.made[0]! };
  }

  /** What the saved summary says, in few words. */
  async function said(shop: Shop) {
    const { plan, purchases, features } = await shop.billing.summary('ada');
    return [plan?.status ?? purchases[0]?.status ?? 'nothing', features.length > 0];
  }

  /** Delivers one event and returns what the summary said before it and after. */
  async function change(shop: Shop, type: string, id: string) {
    const before = await said(shop);
    expect(await send(shop, type, id)).toBe(200);
    return [before, await said(shop)];
  }

  const none = ['nothing', false];

  test('checkout.session.completed, paid and free', async () => {
    const paid = await pressed('themes.lifetime');
    paid.shop.standIn.completeSession(paid.session);
    expect(await change(paid.shop, 'checkout.session.completed', paid.session)).toEqual([
      none,
      ['owned', true],
    ]);
    const free = await pressed('themes.lifetime');
    const coupon = await free.shop.stripe.coupons.create({ percent_off: 100 });
    const promotion = { type: 'coupon' as const, coupon: coupon.id };
    const { code } = await free.shop.stripe.promotionCodes.create({ promotion });
    free.shop.standIn.completeSession(free.session, { promotionCode: code });
    expect(await change(free.shop, 'checkout.session.completed', free.session)).toEqual([
      none,
      ['owned', true],
    ]);
  });

  test.each([
    ['checkout.session.async_payment_succeeded', 'succeeded', ['owned', true]],
    ['checkout.session.async_payment_failed', 'failed', none],
  ] as const)('%s', async (type, result, after) => {
    const { shop, session } = await pressed('themes.lifetime');
    shop.standIn.completeSession(session, { payment: 'processing' });
    await shop.billing.refresh('ada');
    shop.standIn.settlePayment(session, result);
    expect(await change(shop, type, session)).toEqual([['processing', false], [...after]]);
  });

  /** A shop with a subscription that has been read. */
  async function subscribed() {
    const shop = await createShop();
    const bought = await shop.buy('ada', 'pro.monthly');
    await shop.billing.refresh('ada');
    return { shop, ...bought };
  }

  test('customer.subscription.created', async () => {
    const shop = await createShop();
    const { subscription } = await shop.buy('ada', 'pro.monthly');
    expect(await change(shop, 'customer.subscription.created', subscription)).toEqual([
      none,
      ['active', true],
    ]);
  });

  test.each([
    [
      'updated',
      ['ending', true],
      (shop: Shop, id: string) => shop.standIn.endSubscription(id, { atPeriodEnd: true }),
    ],
    ['deleted', ['ended', false], (shop: Shop, id: string) => shop.standIn.endSubscription(id)],
    [
      'paused',
      ['payment-problem', false],
      (shop: Shop, id: string) => shop.standIn.setSubscriptionStatus(id, 'paused'),
    ],
  ] as const)('customer.subscription.%s', async (kind, after, happen) => {
    const { shop, subscription } = await subscribed();
    happen(shop, subscription);
    expect(await change(shop, `customer.subscription.${kind}`, subscription)).toEqual([
      ['active', true],
      [...after],
    ]);
  });

  test('customer.subscription.resumed', async () => {
    const { shop, subscription } = await subscribed();
    shop.standIn.setSubscriptionStatus(subscription, 'paused');
    await shop.billing.refresh('ada');
    shop.standIn.setSubscriptionStatus(subscription, 'active');
    const [, after] = await change(shop, 'customer.subscription.resumed', subscription);
    expect(after).toEqual(['active', true]);
  });

  test('invoice.payment_failed and invoice.paid', async () => {
    const { shop, subscription, invoice } = await subscribed();
    shop.clock.advance(DAY);
    shop.standIn.failSubscription(subscription);
    expect(await change(shop, 'invoice.payment_failed', invoice)).toEqual([
      ['active', true],
      ['payment-problem', true],
    ]);
    shop.standIn.renewSubscription(subscription);
    expect(await change(shop, 'invoice.paid', invoice)).toEqual([
      ['payment-problem', true],
      ['active', true],
    ]);
  });

  /** A shop with a one-time purchase that has been read. */
  async function owner() {
    const shop = await createShop();
    const bought = await shop.buy('ada', 'themes.lifetime');
    await shop.billing.refresh('ada');
    return { shop, ...bought };
  }

  test('charge.succeeded', async () => {
    const shop = await createShop();
    const { charge } = await shop.buy('ada', 'themes.lifetime');
    expect(await change(shop, 'charge.succeeded', charge)).toEqual([none, ['owned', true]]);
  });

  test('charge.refunded', async () => {
    const { shop, charge } = await owner();
    shop.standIn.refund(charge);
    expect(await change(shop, 'charge.refunded', charge)).toEqual([
      ['owned', true],
      ['refunded', false],
    ]);
  });

  test('charge.dispute.created, updated and closed', async () => {
    const { shop, charge } = await owner();
    const dispute = shop.standIn.openDispute(charge);
    expect(await change(shop, 'charge.dispute.created', dispute)).toEqual([
      ['owned', true],
      ['disputed', false],
    ]);
    shop.standIn.settleDispute(dispute, 'won');
    expect(await change(shop, 'charge.dispute.updated', dispute)).toEqual([
      ['disputed', false],
      ['owned', true],
    ]);
    shop.standIn.settleDispute(dispute, 'lost');
    expect(await change(shop, 'charge.dispute.closed', dispute)).toEqual([
      ['owned', true],
      ['refunded', false],
    ]);
  });

  test('for a purchase whose onPurchase never returns is answered after 60 seconds', async () => {
    const told = Promise.withResolvers<void>();
    let calls = 0;
    const shop = await createShop({
      onPurchase: () => {
        calls += 1;
        told.resolve();
        return new Promise<void>(() => {});
      },
    });
    const { session, charge } = await shop.buy('ada', 'themes.lifetime');
    jest.useFakeTimers();
    try {
      const first = send(shop, 'checkout.session.completed', session);
      await told.promise;
      shop.standIn.refund(charge);
      const later = send(shop, 'charge.refunded', charge);
      // The later event is read and saved, and finds the call running.
      await waitUntil(async () => !(await shop.billing.has('ada', 'themes')), {
        fakeTimersActive: () => true,
      });
      // load-proof: what is left of its way there reads the in-memory store, so only microtasks are pending and one turn finishes them
      await yieldEventLoopTurn();
      jest.advanceTimersByTime(59_999);
      expect(codes(shop)).toEqual([]);
      jest.advanceTimersByTime(1);
      expect(await Promise.all([first, later])).toEqual([200, 200]);
    } finally {
      jest.useRealTimers();
    }
    expect(calls).toBe(1);
    expect(codes(shop)).toEqual(['purchase-hook-failed']);
    // Refunded before the call ever finished, so nothing is left to tell.
    expect(await shop.sessions('ada')).toMatchObject([{ hook: 'not-due' }]);
  });

  /** How many reads of the account have been saved. */
  async function reads(shop: Shop) {
    const { facts } = await shop.record('ada');
    return facts?.readNumber ?? 0;
  }

  /** Starts a caller and returns once the read it made is saved. */
  async function saved<Answer>(shop: Shop, start: () => Promise<Answer>) {
    const before = await reads(shop);
    const answer = start();
    await waitUntil(async () => (await reads(shop)) > before);
    return { answer };
  }

  test('shares a running onPurchase call with every caller for that purchase', async () => {
    const gate = Promise.withResolvers<void>();
    let calls = 0;
    const shop = await createShop({
      onPurchase: () => {
        calls += 1;
        return gate.promise;
      },
    });
    const { session, subscription, invoice, charge } = await shop.buy('ada', 'pro.monthly');
    const first = await saved(shop, () => send(shop, 'checkout.session.completed', session));
    const events = [
      ['customer.subscription.created', subscription],
      ['invoice.paid', invoice],
      ['charge.succeeded', charge],
    ] as const;
    const answers = [first.answer];
    for (const [type, id] of events) {
      const { answer } = await saved(shop, () => send(shop, type, id));
      answers.push(answer);
    }
    const refreshed = await saved(shop, () => shop.billing.refresh('ada'));
    const way = await saved(shop, () => shop.billing.fetch(get(`/return?session=${session}`)));
    await quietFor(20);
    expect(calls).toBe(1);
    gate.resolve();
    expect(await Promise.all(answers)).toEqual([200, 200, 200, 200]);
    await refreshed.answer;
    expect(outcome(await way.answer)).toBe('paid');
    expect(calls).toBe(1);
    expect(await shop.sessions('ada')).toMatchObject([{ hook: 'done' }]);
  });

  test('has a shared onPurchase that throws reported once and made again later', async () => {
    const gate = Promise.withResolvers<void>();
    let calls = 0;
    const shop = await createShop({
      onPurchase: async () => {
        calls += 1;
        if (calls > 1) return;
        await gate.promise;
        throw new Error('no');
      },
    });
    await shop.buy('ada', 'themes.lifetime');
    const one = await saved(shop, () => shop.billing.refresh('ada'));
    const two = await saved(shop, () => shop.billing.refresh('ada'));
    await quietFor(20);
    gate.resolve();
    await Promise.all([one.answer, two.answer]);
    expect([calls, codes(shop)]).toEqual([1, ['purchase-hook-failed']]);
    expect(await shop.sessions('ada')).toMatchObject([{ hook: 'waiting' }]);
    await shop.billing.refresh('ada');
    expect(calls).toBe(2);
    expect(await shop.sessions('ada')).toMatchObject([{ hook: 'done' }]);
  });

  test('for a closed account reopens nothing', async () => {
    const shop = await createShop();
    await shop.buy('ada', 'themes.lifetime');
    await shop.billing.closeAccount('ada');
    const { closedAt } = await shop.record('ada');
    const { subscription } = await shop.buy('ada', 'pro.monthly');
    expect(await send(shop, 'customer.subscription.created', subscription)).toBe(200);
    expect(await shop.billing.summary('ada')).toMatchObject({ features: [] });
    expect(await shop.record('ada')).toMatchObject({ closedAt });
    const after = await shop.stripe.subscriptions.retrieve(subscription);
    expect(after.status).toBe('canceled');
  });

  test('customer.deleted', async () => {
    const { shop, customer } = await subscribed();
    shop.standIn.deleteCustomer(customer);
    expect(await change(shop, 'customer.deleted', customer)).toEqual([
      ['active', true],
      ['ended', false],
    ]);
  });
});
