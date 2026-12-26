/** Regressions from the security review made before the package was published. */

import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { afterEach, describe, expect, jest, test } from 'bun:test';
import { Stripe } from 'stripe';
import {
  createShop,
  overriding,
  requestOf,
  SECRET_KEY,
  shopCatalog,
  WEBHOOK_SECRET,
  type Fetch,
  type Shop,
} from './billing.test-support.ts';
import { createBilling } from './billing.ts';
import {
  destination,
  ORIGIN,
  outcome,
  post,
  press,
  sessionWatch,
  statusFor,
} from './checkout.test-support.ts';
import { createStripeStandIn } from './testing.ts';

afterEach(() => void jest.useRealTimers());

const codes = (shop: Shop) => shop.errors.map(({ code }) => code);

describe('a recorded customer that no longer names the account', () => {
  async function renamed(metadata: Record<string, string> = {}) {
    const shop = await createShop();
    const bought = await shop.buy('ada', 'pro.monthly');
    await shop.billing.refresh('ada');
    const watch = sessionWatch(shop);
    const { billing } = watch.caller();
    await press(billing, 'themes.lifetime');
    const { id: price } = await shop.priceId('themes.lifetime');
    const theirs = await shop.stripe.checkout.sessions.create({
      customer: bought.customer,
      mode: 'payment',
      line_items: [{ price, quantity: 1 }],
      metadata: { application: 'shop', account: 'grace' },
    });
    shop.standIn.setMetadata(bought.customer, metadata);
    return { shop, watch, billing, theirs: theirs.id, ...bought };
  }

  const owners: [string, Record<string, string>][] = [
    ['nobody', {}],
    ['another account', { application: 'shop', account: 'grace' }],
    ['another application', { application: 'other', account: 'ada' }],
  ];

  test.each(owners)('that names %s makes closing reject', async (_owner, metadata) => {
    const made = await renamed(metadata);
    await made.shop.billing.grant('ada', { feature: 'export', reason: 'Beta tester' });
    for (const _ of [1, 2]) {
      expect(await rejectionOf(made.billing.closeAccount('ada'))).toMatchObject({
        name: 'BillingError',
        code: 'foreign-object',
        accountId: 'ada',
      });
    }
    // Everything that is safely the account's is done.
    expect(await made.shop.record('ada')).toMatchObject({
      grants: [],
      closedAt: expect.any(Number) as number,
    });
    expect(await made.watch.statusOf(made.watch.made[0]!)).toBe('expired');
    // And nothing on the customer that may now be someone else's is.
    const subscription = await made.shop.stripe.subscriptions.retrieve(made.subscription);
    expect(subscription.status).toBe('active');
    expect(await made.watch.statusOf(made.theirs)).toBe('open');
  });

  test('gets failed from checkout, and no second subscription', async () => {
    const made = await renamed();
    const before = made.watch.made.length;
    for (const price of ['pro.monthly', 'basic.monthly', 'themes.lifetime']) {
      expect(outcome(await press(made.billing, price))).toBe('failed');
    }
    expect(made.watch.made).toHaveLength(before);
    expect(codes(made.shop)).toContain('foreign-object');
  });

  test('gets no portal onto that customer', async () => {
    const { billing } = await renamed();
    const response = await billing.fetch(post('/portal', {}));
    expect(outcome(response)).toBe('failed');
  });

  test('does not stop closing when Stripe deleted it', async () => {
    const shop = await createShop();
    const { customer } = await shop.buy('ada', 'pro.monthly');
    shop.standIn.deleteCustomer(customer);
    await shop.billing.closeAccount('ada');
  });
});

describe('a checkout or portal form', () => {
  const routes = ['/checkout', '/portal'] as const;

  const streamed = (path: string, body: ReadableStream<Uint8Array>, headers = {}) =>
    new Request(`${ORIGIN}/billing${path}`, {
      method: 'POST',
      headers: {
        'sec-fetch-site': 'same-origin',
        'x-account': 'ada',
        'content-type': 'application/x-www-form-urlencoded',
        ...headers,
      },
      body,
    });

  /** Far more than the limit, and an end, so that a route that reads it all fails and stops. */
  function endless() {
    const seen = { pulled: 0, cancelled: false };
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (seen.pulled === 64) return controller.close();
        seen.pulled += 1;
        controller.enqueue(new Uint8Array(4 * 1024).fill(97));
      },
      cancel() {
        seen.cancelled = true;
      },
    });
    return { body, seen };
  }

  test('takes a return address of 2,048 Japanese characters', async () => {
    const shop = await createShop();
    const returnTo = `/${'あ'.repeat(2047)}`;
    const response = await press(shop.billing, 'pro.monthly', returnTo);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toStartWith('https://checkout.stripe.test/');
  });

  test.each(routes)('over 32 KiB gets 413 from %s without being read on', async (path) => {
    const shop = await createShop();
    const { body, seen } = endless();
    const asked = shop.standIn.requests.length;
    const response = await shop.billing.fetch(streamed(path, body));
    expect(response.status).toBe(413);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(seen.cancelled).toBe(true);
    expect(seen.pulled).toBeLessThan(12);
    expect(shop.standIn.requests).toHaveLength(asked);
  });

  test('of exactly 32 KiB is read, and one byte more is not', async () => {
    const shop = await createShop();
    const sized = (bytes: number) => {
      const fields = 'price=pro.monthly&padding=';
      return post('/checkout', {
        price: 'pro.monthly',
        padding: 'a'.repeat(bytes - fields.length),
      });
    };
    expect(await statusFor(shop.billing.fetch(sized(32 * 1024)))).toBe(303);
    expect(await statusFor(shop.billing.fetch(sized(32 * 1024 + 1)))).toBe(413);
  });

  test('that stops arriving gets 408 after 10 seconds', async () => {
    const shop = await createShop();
    const reached = Promise.withResolvers<void>();
    const body = new ReadableStream<Uint8Array>(
      { pull: () => reached.resolve() },
      { highWaterMark: 0 },
    );
    jest.useFakeTimers();
    try {
      let status: number | undefined;
      const answered = shop.billing
        .fetch(streamed('/checkout', body))
        .then((response) => (status = response.status));
      await reached.promise;
      jest.advanceTimersByTime(9999);
      expect(status).toBeUndefined();
      jest.advanceTimersByTime(1);
      expect(await answered).toBe(408);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('a failure of Stripe', () => {
  const refusal = () =>
    Response.json(
      {
        error: {
          type: 'invalid_request_error',
          code: 'parameter_invalid',
          message: 'Failed for card@example.com with sk_test_****1234',
        },
      },
      { status: 400, headers: { 'request-id': 'req_abc123', 'stripe-should-retry': 'false' } },
    );

  async function failing(fetch: Fetch) {
    const shop = await createShop();
    await shop.buy('ada', 'pro.monthly');
    await shop.billing.refresh('ada');
    return shop.connect({ fetch }).billing;
  }

  test.each(['refresh', 'closeAccount'] as const)(
    'rejects %s with a BillingError holding nothing of its message',
    async (method) => {
      const billing = await failing(async () => refusal());
      const error = (await rejectionOf(billing[method]('ada'))) as Error;
      expect(error).toMatchObject({
        name: 'BillingError',
        code: 'stripe-failed',
        accountId: 'ada',
      });
      for (const part of ['invalid_request_error', 'parameter_invalid', 'req_abc123']) {
        expect(error.message).toContain(part);
      }
      for (const secret of ['Failed for', '@', 'sk_test_']) {
        expect(error.message).not.toContain(secret);
      }
      expect(error.cause).toBeUndefined();
      expect(Object.keys(error).toSorted()).toEqual(['accountId', 'code', 'name']);
    },
  );

  test('of the key rejects the same way', async () => {
    const billing = await failing(createStripeStandIn({ secretKey: 'sk_test_other' }).fetch);
    const error = (await rejectionOf(billing.refresh('ada'))) as Error;
    expect(error).toMatchObject({ code: 'stripe-failed' });
    expect(error.message).not.toContain('****');
  });

  test('is not what a failure of the store is', async () => {
    const shop = await createShop();
    const broken = new Error('The disk is full.');
    const { billing } = shop.connect({
      storage: overriding(shop.storage, { get: () => Promise.reject(broken) }),
    });
    expect(await rejectionOf(billing.refresh('ada'))).toBe(broken);
  });
});

describe('a signed event about an object Stripe does not have', () => {
  async function deliver(shop: Shop, type: string, id: string, fetch = shop.standIn.fetch) {
    const payload = JSON.stringify({
      object: 'v2.core.event',
      type: `v1.${type}`,
      related_object: { id },
    });
    const signature = await new Stripe(SECRET_KEY).webhooks.generateTestHeaderStringAsync({
      payload,
      secret: WEBHOOK_SECRET,
    });
    const response = await shop.connect({ fetch }).billing.fetch(
      new Request(`${ORIGIN}/billing/webhook`, {
        method: 'POST',
        headers: { 'stripe-signature': signature },
        body: payload,
      }),
    );
    return response.status;
  }

  test.each([
    'checkout.session.completed',
    'customer.subscription.updated',
    'invoice.paid',
    'charge.succeeded',
    'charge.dispute.created',
  ])('gets 200 for %s, and says the account may be another', async (type) => {
    const shop = await createShop();
    // The key of another Stripe account.
    const status = await deliver(shop, type, 'obj_1', createStripeStandIn().fetch);
    expect(status).toBe(200);
    expect(shop.errors).toMatchObject([{ code: 'webhook-misconfigured' }]);
    expect(shop.errors[0]!.message).toContain('different accounts');
  });

  test('says nothing for a deleted customer’s own event', async () => {
    const shop = await createShop();
    const { customer } = await shop.buy('ada', 'themes.lifetime');
    shop.standIn.deleteCustomer(customer);
    expect(await deliver(shop, 'customer.deleted', customer)).toBe(200);
    expect(shop.errors).toEqual([]);
  });
});

describe('a purchase refunded or lost before onPurchase was told', () => {
  type Undo = (shop: Shop, charge: string) => void;
  const undone: [string, Undo][] = [
    ['refunded in full', (shop, charge) => shop.standIn.refund(charge)],
    [
      'lost to a dispute',
      (shop, charge) => shop.standIn.settleDispute(shop.standIn.openDispute(charge), 'lost'),
    ],
  ];

  async function hooked() {
    const hook = { calls: 0, failing: false };
    const shop = await createShop({
      onPurchase: () => {
        hook.calls += 1;
        if (hook.failing) throw new Error('Not yet.');
      },
    });
    const { charge } = await shop.buy('ada', 'themes.lifetime');
    return { shop, hook, charge };
  }

  test.each(undone)('%s is done without a call', async (_how, undo) => {
    const { shop, hook, charge } = await hooked();
    undo(shop, charge);
    await shop.billing.refresh('ada');
    expect(hook.calls).toBe(0);
    expect(await shop.sessions('ada')).toMatchObject([{ hook: 'not-due' }]);
  });

  test.each(undone)('%s while it waits is done without another call', async (_how, undo) => {
    const { shop, hook, charge } = await hooked();
    hook.failing = true;
    await shop.billing.refresh('ada');
    undo(shop, charge);
    hook.failing = false;
    await shop.billing.refresh('ada');
    expect(hook.calls).toBe(1);
    expect(await shop.sessions('ada')).toMatchObject([{ hook: 'not-due' }]);
  });

  test('is told of one owned again, once', async () => {
    const { shop, hook, charge } = await hooked();
    const dispute = shop.standIn.openDispute(charge);
    shop.standIn.settleDispute(dispute, 'lost');
    await shop.billing.refresh('ada');
    expect(hook.calls).toBe(0);
    shop.standIn.settleDispute(dispute, 'won');
    await shop.billing.refresh('ada');
    await shop.billing.refresh('ada');
    expect(hook.calls).toBe(1);
    expect(await shop.sessions('ada')).toMatchObject([{ hook: 'done' }]);
  });

  test('is still told of one refunded in part', async () => {
    const { shop, hook, charge } = await hooked();
    shop.standIn.refund(charge, 100);
    await shop.billing.refresh('ada');
    expect(hook.calls).toBe(1);
  });
});

describe('closing an account', () => {
  const returnTo = '/people/jane-doe?invite=abc';

  test.each(['its metadata is repaired', 'it is deleted'])(
    'keeps rejecting over a foreign customer until %s',
    async (repair) => {
      const shop = await createShop();
      const { customer } = await shop.buy('ada', 'pro.monthly');
      const found = await shop.stripe.customers.retrieve(customer);
      if (found.deleted) throw new Error('The customer is deleted already.');
      const { metadata } = found;
      shop.standIn.setMetadata(customer, {});
      for (let attempt = 0; attempt < 2; attempt += 1) {
        expect(await rejectionOf(shop.billing.closeAccount('ada'))).toMatchObject({
          code: 'foreign-object',
        });
      }
      if (repair === 'it is deleted') shop.standIn.deleteCustomer(customer);
      else shop.standIn.setMetadata(customer, metadata);
      await shop.billing.closeAccount('ada');
    },
  );

  test('clears where its checkout was to return', async () => {
    const shop = await createShop();
    await press(shop.billing, 'pro.monthly', returnTo);
    await shop.billing.closeAccount('ada');
    expect(await shop.record('ada')).toMatchObject({ checkout: { returnTo: '/' } });
  });

  test('saves none when the session is learned only then', async () => {
    const shop = await createShop();
    await shop.customers.ensureCustomer({ id: 'ada' });
    const { billing } = shop.connect({
      fetch: async (input, init) => {
        const response = await shop.standIn.fetch(input, init);
        if (requestOf(input, init) !== 'POST /v1/checkout/sessions') return response;
        return Response.json(
          { error: { type: 'api_error' } },
          { status: 409, headers: { 'stripe-should-retry': 'false' } },
        );
      },
    });
    await press(billing, 'pro.monthly', returnTo);
    await shop.billing.closeAccount('ada');
    expect(await shop.record('ada')).toMatchObject({ checkout: { returnTo: '/' } });
  });
});

describe('a price that belongs to another application', () => {
  test('is not sold under this catalog’s lookup key', async () => {
    const shop = await createShop();
    const product = await shop.stripe.products.create({ name: 'Other' });
    await shop.stripe.prices.create({
      product: product.id,
      currency: 'usd',
      unit_amount: 500,
      recurring: { interval: 'month' },
      lookup_key: 'shop.basic.monthly',
      transfer_lookup_key: true,
      metadata: { application: 'other' },
    });
    const watch = sessionWatch(shop);
    const response = await press(watch.caller().billing, 'basic.monthly');
    expect(destination(response)).toBe(`${ORIGIN}/settings?billing=failed`);
    expect(watch.made).toEqual([]);
    expect(codes(shop)).toEqual(['catalog-not-pushed']);
  });
});

describe('the webhook secret', () => {
  const make = (webhookSecret: string) => async () => {
    const shop = await createShop();
    return createBilling({
      catalog: shopCatalog('shop'),
      storage: shop.storage,
      origin: ORIGIN,
      account: () => null,
      stripe: { secretKey: SECRET_KEY, webhookSecret },
    });
  };

  test.each(['whsec_', 'whsec_123456789012345'])('%p is too short', async (secret) => {
    expect(((await rejectionOf(make(secret)())) as Error).message).toContain('16 characters');
  });

  test('of 16 characters after the prefix is taken', async () => {
    expect(await make('whsec_1234567890123456')()).toHaveProperty('fetch');
  });
});
