/** The checkout, the portal and the way back, asked as a browser asks them. */

import { MemoryStorage } from '@lostgradient/storage';
import { afterEach, describe, expect, jest, test } from 'bun:test';
import {
  createShop,
  DAY,
  headerAccount,
  HOUR,
  ORIGIN,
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
import { defineCatalog, monthly, once } from './catalog.ts';
import {
  destination,
  get,
  isCheckout,
  isPortal,
  outcome,
  post,
  press,
  sessionWatch,
  statusFor,
} from './checkout.test-support.ts';
import { clientFor, push } from './push.test-support.ts';

const codes = (shop: Shop) => shop.errors.map(({ code }) => code);

// A test that times out never reaches its own restore, and fake timers left on fail those after it.
afterEach(() => void jest.useRealTimers());

/** The id of the only session the watch saw made last. */
const lastOf = (made: string[]) => made.at(-1)!;

/** A shop with a watch over its sessions, and a caller that reaches Stripe through it. */
async function world(options: Parameters<typeof createShop>[0] = {}) {
  const shop = await createShop(options);
  const watch = sessionWatch(shop);
  return { shop, watch, billing: watch.caller().billing };
}

type World = Awaited<ReturnType<typeof world>>;

/** Presses a price and pays for it. */
async function checkOut(
  { shop, watch, billing }: World,
  price: string,
  payment: Parameters<Shop['standIn']['completeSession']>[1] = {},
) {
  expect(isCheckout(destination(await press(billing, price)))).toBe(true);
  const session = lastOf(watch.made);
  const done = shop.standIn.completeSession(session, payment);
  return { session, ...done };
}

const back = (billing: World['billing'], session: string, account: string | null = 'ada') =>
  billing.fetch(get(`/return?session=${session}`, account));

describe('the options of the routes', () => {
  const options = {
    catalog: shopCatalog('shop'),
    storage: new MemoryStorage(),
    stripe: { secretKey: SECRET_KEY, webhookSecret: WEBHOOK_SECRET },
    account: headerAccount,
    origin: ORIGIN,
  };

  test.each([
    'https://shop.test',
    'https://shop.test:8443',
    'http://localhost:3000',
    'http://app.localhost',
    'http://127.0.0.1',
    'http://[::1]:8787',
  ])('take %s as an origin', (origin) => {
    expect(() => createBilling({ ...options, origin })).not.toThrow();
  });

  test.each([
    'http://shop.test',
    'https://shop.test/',
    'https://shop.test/app',
    'https://SHOP.test',
    'https://shop.test:443',
    'ftp://localhost',
    'shop.test',
    '',
  ])('refuse %p as an origin', (origin) => {
    expect(() => createBilling({ ...options, origin })).toThrow('origin is exactly');
  });

  test.each(['/billing', '/app/billing', '/', '/caf%C3%A9'])('take %s as a base path', (path) => {
    expect(() => createBilling({ ...options, basePath: path })).not.toThrow();
  });

  test.each(['billing', '', '//x', '/a/', '/a?b', '/a#b', '/a\\b', '/a b', '/a/../b'])(
    'refuse %p as a base path',
    (basePath) => {
      expect(() => createBilling({ ...options, basePath })).toThrow('basePath is a path');
    },
  );

  test('refuse a sign-in page on another site', () => {
    for (const signInPage of ['https://evil.test/in', '//evil.test', 'sign-in']) {
      expect(() => createBilling({ ...options, signInPage })).toThrow('signInPage is a path');
    }
  });

  test('start takes only the origin and base path billing was given', () => {
    const billing = createBilling(options);
    expect(billing.rootPaths('/app')).toEqual([]);
    expect(typeof billing.start({ publicOrigin: ORIGIN, mountPath: '/billing' }).fetch).toBe(
      'function',
    );
    expect(() =>
      billing.start({ publicOrigin: 'https://other.test', mountPath: '/billing' }),
    ).toThrow('another origin');
    expect(() => billing.start({ publicOrigin: ORIGIN, mountPath: '/app/billing' })).toThrow(
      'another path',
    );
  });
});

describe('a request alone', () => {
  test('is served with the base path in place or removed', async () => {
    const { billing } = await world();
    for (const path of ['/billing/return?cancelled=1', '/return?cancelled=1']) {
      const response = await billing.fetch(
        new Request(`${ORIGIN}${path}`, { headers: { 'x-account': 'ada' } }),
      );
      expect(outcome(response)).toBe('cancelled');
    }
  });

  test('gets 404 for an unknown path and 405 for a wrong method, and no-store', async () => {
    const { billing } = await world();
    for (const path of [
      '/',
      '/billing',
      '/billing/nothing',
      '/billing/checkout/extra',
      '/a/return',
    ]) {
      const response = await billing.fetch(new Request(`${ORIGIN}${path}`));
      expect([path, response.status]).toEqual([path, 404]);
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
    for (const [method, path, allowed] of [
      ['GET', '/billing/checkout', 'POST'],
      ['GET', '/billing/portal', 'POST'],
      ['POST', '/billing/return', 'GET'],
      ['HEAD', '/billing/return', 'GET'],
    ] as const) {
      const response = await billing.fetch(new Request(`${ORIGIN}${path}`, { method }));
      expect([response.status, response.headers.get('allow')]).toEqual([405, allowed]);
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
  });
});

describe('a checkout', () => {
  test('is Stripe\u2019s page for the price, with the account and its metadata', async () => {
    const made = await world();
    const response = await press(made.billing, 'pro.monthly');
    expect(response.status).toBe(303);
    const session = await made.shop.stripe.checkout.sessions.retrieve(lastOf(made.watch.made));
    expect(destination(response)).toBe(session.url!);
    const metadata = { application: 'shop', account: 'ada', price: 'pro.monthly' };
    const { customers } = await made.shop.record('ada');
    expect(session).toMatchObject({
      customer: customers[0]!.id,
      mode: 'subscription',
      metadata,
      integration_identifier: 'lostgradient-billing-qmzktwrv',
      managed_payments: { enabled: true },
      success_url: `${ORIGIN}/billing/return?session={CHECKOUT_SESSION_ID}`,
      cancel_url: `${ORIGIN}/billing/return?cancelled=1`,
    });
    const { subscription } = made.shop.standIn.completeSession(session.id);
    expect(await made.shop.stripe.subscriptions.retrieve(subscription!)).toMatchObject({
      metadata,
    });
  });

  test('has no Managed Payments when the seller is the application', async () => {
    const made = await world();
    const catalog = defineCatalog({ ...made.shop.catalog, seller: 'self' });
    const { billing } = made.shop.connect({ catalog, fetch: made.watch.fetch });
    await press(billing, 'themes.lifetime');
    const session = await made.shop.stripe.checkout.sessions.retrieve(lastOf(made.watch.made));
    expect(session).toMatchObject({ mode: 'payment', managed_payments: null });
  });

  test('gets 400 for a price the catalog does not have, or a retired one', async () => {
    const made = await world();
    for (const price of ['pro.daily', 'gold.monthly', 'pro', 'pro.monthly.x', 'constructor.name']) {
      expect([price, await statusFor(press(made.billing, price))]).toEqual([price, 400]);
    }
    const { pro, ...others } = made.shop.catalog.products;
    const retired = defineCatalog({
      ...made.shop.catalog,
      products: { ...others, pro: { ...pro, retired: true } },
    });
    const { billing } = made.shop.connect({ catalog: retired, fetch: made.watch.fetch });
    expect(await statusFor(press(billing, 'pro.monthly'))).toBe(400);
    expect(await statusFor(billing.fetch(post('/checkout', {})))).toBe(400);
    expect(made.watch.made).toEqual([]);
  });

  test.each([
    ['another amount', { prices: { monthly: monthly(999) } }],
    ['another interval', { prices: { monthly: { interval: 'yearly' as const, amount: 1200 } } }],
    ['no price in Stripe', { prices: { monthly: monthly(1200), weekly: monthly(300) } }],
  ])(
    'goes back with failed for %s, and reports the catalog as not pushed',
    async (what, change) => {
      const made = await world();
      const { pro, ...others } = made.shop.catalog.products;
      const catalog = defineCatalog({
        ...made.shop.catalog,
        products: { ...others, pro: { ...pro, ...change } },
      });
      const { billing } = made.shop.connect({ catalog, fetch: made.watch.fetch });
      const price = what === 'no price in Stripe' ? 'pro.weekly' : 'pro.monthly';
      expect(outcome(await press(billing, price))).toBe('failed');
      expect(codes(made.shop)).toEqual(['catalog-not-pushed']);
      expect(made.watch.made).toEqual([]);
    },
  );

  test('goes back with failed for a currency that differs', async () => {
    const made = await world();
    const catalog = defineCatalog({ ...made.shop.catalog, currency: 'eur' });
    const { billing } = made.shop.connect({ catalog, fetch: made.watch.fetch });
    expect(outcome(await press(billing, 'pro.monthly'))).toBe('failed');
    expect(codes(made.shop)).toEqual(['catalog-not-pushed']);
  });

  test('has a field for a promotion code unless the application turns it off', async () => {
    const made = await world();
    await made.billing.fetch(post('/checkout', { price: 'pro.monthly', code: 'FREE' }));
    const session = await made.shop.stripe.checkout.sessions.retrieve(lastOf(made.watch.made));
    expect(session).toMatchObject({ allow_promotion_codes: true, amount_total: 1200 });
    const without = made.shop.connect({ promotionCodes: false, fetch: made.watch.fetch });
    await press(without.billing, 'themes.lifetime');
    const other = await made.shop.stripe.checkout.sessions.retrieve(lastOf(made.watch.made));
    expect(other.allow_promotion_codes).toBe(false);
  });
});

describe('who may press', () => {
  const routes = ['/checkout', '/portal'] as const;
  const fields = { price: 'pro.monthly' };

  test.each(routes)('%s passes a form of this site alone', async (path) => {
    const made = await world();
    const answered = (headers: Record<string, string>) =>
      statusFor(made.billing.fetch(post(path, fields, headers)));
    expect(await answered({ 'sec-fetch-site': 'same-origin' })).toBe(303);
    expect(await answered({ origin: ORIGIN })).toBe(303);
    for (const headers of [
      {},
      { origin: 'https://evil.test' },
      { origin: 'null' },
      { 'sec-fetch-site': 'same-site' },
      { 'sec-fetch-site': 'cross-site', origin: ORIGIN },
      { 'sec-fetch-site': 'none' },
      { 'sec-fetch-site': '' },
    ]) {
      expect([headers, await answered(headers)]).toEqual([headers, 403]);
    }
  });

  test.each(routes)('%s sends a person with no account to sign in', async (path) => {
    const made = await world();
    const asked = post(path, { ...fields, returnTo: '/a?b=1' }, undefined, null);
    expect(await statusFor(made.billing.fetch(asked))).toBe(401);
    const { billing } = made.shop.connect({ signInPage: '/sign-in?from=billing' });
    const response = await billing.fetch(
      post(path, { ...fields, returnTo: '/a?b=1' }, undefined, null),
    );
    expect(destination(response)).toBe(`${ORIGIN}/sign-in?from=billing&returnTo=%2Fa%3Fb%3D1`);
    expect(made.shop.standIn.requests.filter(({ path: at }) => at.includes('sessions'))).toEqual(
      [],
    );
  });

  test.each(routes)('%s refuses an account that cannot manage', async (path) => {
    const made = await world();
    const headers = { 'sec-fetch-site': 'same-origin', 'x-can-manage': 'false' };
    expect(await statusFor(made.billing.fetch(post(path, fields, headers)))).toBe(403);
    expect(made.watch.made).toEqual([]);
  });

  test.each(routes)('%s gets 400 for a body that is not a form', async (path) => {
    const made = await world();
    const request = new Request(`${ORIGIN}/billing${path}`, {
      method: 'POST',
      headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
      body: '{}',
    });
    expect(await statusFor(made.billing.fetch(request))).toBe(400);
  });
});

describe('what an account already has', () => {
  const sentTo = async (made: World, price: string) => press(made.billing, price);

  test('a processing subscription goes back with processing', async () => {
    const made = await world();
    await checkOut(made, 'pro.monthly', { payment: 'processing' });
    for (const price of ['pro.monthly', 'basic.monthly']) {
      expect(outcome(await sentTo(made, price))).toBe('processing');
    }
    expect(isCheckout(destination(await sentTo(made, 'themes.lifetime')))).toBe(true);
  });

  test.each([
    ['active', () => {}],
    ['ending', (shop: Shop, id: string) => shop.standIn.endSubscription(id, { atPeriodEnd: true })],
    ['past due', (shop: Shop, id: string) => shop.standIn.failSubscription(id)],
    ['unpaid', (shop: Shop, id: string) => shop.standIn.setSubscriptionStatus(id, 'unpaid')],
  ])('a subscription that is %s goes to the portal', async (_how, change) => {
    const made = await world();
    const { subscription } = await checkOut(made, 'pro.monthly');
    change(made.shop, subscription!);
    expect(isPortal(destination(await sentTo(made, 'basic.monthly')))).toBe(true);
    expect(made.watch.made).toHaveLength(1);
    expect(isCheckout(destination(await sentTo(made, 'themes.lifetime')))).toBe(true);
  });

  test('a subscription that ended is bought again', async () => {
    const made = await world();
    const { subscription } = await checkOut(made, 'pro.monthly');
    made.shop.standIn.endSubscription(subscription!);
    expect(isCheckout(destination(await sentTo(made, 'pro.monthly')))).toBe(true);
    expect(made.watch.made).toHaveLength(2);
  });

  test.each([
    ['owned', {}, () => {}],
    ['processing', { payment: 'processing' as const }, () => {}],
    ['disputed', {}, (shop: Shop, charge: string) => void shop.standIn.openDispute(charge)],
  ])('a one-time product that is %s goes back saying so', async (word, payment, change) => {
    const made = await world();
    const { charge } = await checkOut(made, 'themes.lifetime', payment);
    change(made.shop, charge);
    expect(outcome(await sentTo(made, 'themes.lifetime'))).toBe(word);
    expect(isCheckout(destination(await sentTo(made, 'pro.monthly')))).toBe(true);
  });

  test('a refunded product is bought again', async () => {
    const made = await world();
    const { charge } = await checkOut(made, 'themes.lifetime');
    made.shop.standIn.refund(charge);
    expect(isCheckout(destination(await sentTo(made, 'themes.lifetime')))).toBe(true);
    expect(made.watch.made).toHaveLength(2);
  });

  test('a failed slow payment is tried again with a new session', async () => {
    const made = await world();
    const { session } = await checkOut(made, 'themes.lifetime', { payment: 'processing' });
    made.shop.standIn.settlePayment(session, 'failed');
    expect(isCheckout(destination(await sentTo(made, 'themes.lifetime')))).toBe(true);
  });
});

describe('the one open checkout', () => {
  test('is expired when the price is pushed again, so the old amount is never sold', async () => {
    const made = await world();
    await press(made.billing, 'pro.monthly');
    const first = lastOf(made.watch.made);
    const { pro, ...others } = made.shop.catalog.products;
    const catalog = defineCatalog({
      ...made.shop.catalog,
      products: { ...others, pro: { ...pro, prices: { monthly: monthly(1500) } } },
    });
    await push(clientFor(made.shop.standIn.fetch), catalog);
    const { billing } = made.shop.connect({ catalog, fetch: made.watch.fetch });
    await press(billing, 'pro.monthly');
    expect(await made.watch.statusOf(first)).toBe('expired');
    expect(await made.watch.open()).toHaveLength(1);
  });

  /** A fetch that says the key is in use for the first `times` creates of a session. */
  function inUse(made: World, times: number) {
    let refused = 0;
    const fetch: Fetch = async (input, init) => {
      if (requestOf(input, init) === 'POST /v1/checkout/sessions' && refused < times) {
        refused += 1;
        return stripeFailure(409, 'idempotency_key_in_use');
      }
      return made.watch.fetch(input, init);
    };
    return { fetch, refused: () => refused };
  }

  test('waits for a key in use, at most five times', async () => {
    const made = await world();
    const { fetch, refused } = inUse(made, 5);
    const { billing } = made.shop.connect({ fetch });
    expect(isCheckout(destination(await press(billing, 'pro.monthly')))).toBe(true);
    expect(refused()).toBe(5);
  });

  test('saves nothing when the key is still in use, and goes back with failed', async () => {
    const made = await world();
    await press(made.billing, 'pro.monthly', '/first');
    const { record } = { record: await made.shop.record('ada') };
    // A press that joins a checkout with no session yet, as one still being made has none.
    const unmade = { ...record.checkout!, session: null };
    await made.shop.put(made.shop.keys.account('ada'), { ...record, checkout: unmade });
    const { fetch, refused } = inUse(made, 6);
    const { billing } = made.shop.connect({ fetch });
    expect(outcome(await press(billing, 'pro.monthly', '/second'))).toBe('failed');
    expect(refused()).toBe(6);
    const { checkout } = await made.shop.record('ada');
    expect(checkout).toEqual(unmade);
    expect(codes(made.shop)).toEqual(['checkout-failed']);
  });

  test('makes the only session when two requests with one key meet', async () => {
    const made = await world();
    const stripe = made.shop.stripe;
    const { id: price } = await made.shop.priceId('themes.lifetime');
    const customer = await made.shop.customers.ensureCustomer({ id: 'ada' });
    const create = () =>
      stripe.checkout.sessions.create(
        { customer, mode: 'payment', line_items: [{ price, quantity: 1 }] },
        { idempotencyKey: 'one', maxNetworkRetries: 0 },
      );
    const results = await Promise.allSettled([create(), create()]);
    expect(results.map(({ status }) => status)).toEqual(['fulfilled', 'rejected']);
    expect((results[1] as PromiseRejectedResult).reason).toMatchObject({
      statusCode: 409,
      code: 'idempotency_key_in_use',
    });
  });

  test.each([
    ['Stripe answers 500 to its key', 0, true],
    ['its key is 23 hours old', 23 * HOUR, false],
  ])('lists, expires and uses a new key when %s', async (_why, age, spent) => {
    const made = await world();
    await made.shop.customers.ensureCustomer({ id: 'ada' });
    if (spent) made.shop.standIn.failNextPost({ afterTheWork: true });
    // Stripe makes the session and the press never hears of it.
    const lost: Fetch = async (input, init) => {
      const response = await made.watch.fetch(input, init);
      if (spent || requestOf(input, init) !== 'POST /v1/checkout/sessions') return response;
      return stripeFailure(503);
    };
    const first = made.shop.connect({ fetch: lost });
    expect(outcome(await press(first.billing, 'pro.monthly'))).toBe('failed');
    const { checkout: saved } = await made.shop.record('ada');
    const before = saved!;
    expect(before.session).toBeNull();
    made.shop.clock.advance(age);
    expect(isCheckout(destination(await press(made.billing, 'pro.monthly')))).toBe(true);
    const { checkout: next } = await made.shop.record('ada');
    const after = next!;
    expect(after.idempotencyKey).not.toBe(before.idempotencyKey);
    const listed = await made.shop.stripe.checkout.sessions.list({ customer: after.customer });
    expect(listed.data.filter(({ status }) => status === 'open').map(({ id }) => id)).toEqual([
      after.session!,
    ]);
  });

  test('sends the same key within 23 hours, and finds the session it made', async () => {
    const made = await world();
    const lost: Fetch = async (input, init) => {
      const response = await made.watch.fetch(input, init);
      return requestOf(input, init) === 'POST /v1/checkout/sessions'
        ? stripeFailure(503)
        : response;
    };
    await press(made.shop.connect({ fetch: lost }).billing, 'pro.monthly');
    made.shop.clock.advance(DAY - 2 * HOUR);
    await press(made.billing, 'pro.monthly');
    expect(made.watch.made).toHaveLength(1);
  });

  test('is read from a record written before it, and before the other added fields', async () => {
    const made = await world();
    await checkOut(made, 'pro.monthly');
    await made.shop.billing.refresh('ada');
    const record = await made.shop.record('ada');
    const { checkout: _, ...older } = record;
    const facts = {
      ...record.facts!,
      sessions: record.facts!.sessions.map(({ total: __, ...session }) => session),
      subscriptions: record.facts!.subscriptions.map(
        ({ nextAmount: __, ...subscription }) => subscription,
      ),
    };
    await made.shop.put(made.shop.keys.account('ada'), { ...older, facts });
    expect(await made.shop.billing.summary('ada')).toMatchObject({
      plan: { status: 'active' },
      features: ['export', 'priority'],
    });
    expect(isPortal(destination(await press(made.billing, 'pro.monthly')))).toBe(true);
  });
});

describe('the way back', () => {
  test.each([
    ['a paid one-time product', 'themes.lifetime', {}, undefined, 'paid'],
    ['a paid subscription', 'pro.monthly', {}, undefined, 'paid'],
    [
      'a slow one-time payment',
      'themes.lifetime',
      { payment: 'processing' },
      undefined,
      'processing',
    ],
    [
      'a slow subscription payment',
      'pro.monthly',
      { payment: 'processing' },
      undefined,
      'processing',
    ],
    ['a failed one-time payment', 'themes.lifetime', { payment: 'processing' }, 'failed', 'failed'],
    ['a failed first invoice', 'pro.monthly', { payment: 'processing' }, 'failed', 'failed'],
  ] as const)('of %s says so', async (_what, price, payment, settled, word) => {
    const made = await world();
    const { session } = await checkOut(made, price, payment);
    if (settled !== undefined) made.shop.standIn.settlePayment(session, settled);
    const response = await back(made.billing, session);
    expect(destination(response)).toBe(`${ORIGIN}/settings?billing=${word}`);
    const { checkedAt } = await made.shop.billing.summary('ada');
    expect(checkedAt).not.toBeNull();
  });

  test('of an open or expired session says failed', async () => {
    const made = await world();
    await press(made.billing, 'pro.monthly');
    const session = lastOf(made.watch.made);
    expect(outcome(await back(made.billing, session))).toBe('failed');
    await made.shop.stripe.checkout.sessions.expire(session);
    expect(outcome(await back(made.billing, session))).toBe('failed');
  });

  test('gets 404 for another account, another application or an unknown id', async () => {
    const made = await world();
    const { session } = await checkOut(made, 'themes.lifetime');
    const other = await createShop({ standIn: made.shop.standIn, application: 'other' });
    for (const [billing, id, account] of [
      [made.billing, session, 'grace'],
      [other.billing, session, 'ada'],
      [made.billing, 'cs_999', 'ada'],
      [made.billing, 'cs_1/expire', 'ada'],
      [made.billing, '', 'ada'],
    ] as const) {
      const response = await back(billing, id, account);
      expect([id, account, response.status]).toEqual([id, account, 404]);
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
    expect(await statusFor(made.billing.fetch(get('/return')))).toBe(404);
  });

  test('from Stripe\u2019s cancel address says cancelled, at / with no returnTo saved', async () => {
    const made = await world();
    const cancelled = () => made.billing.fetch(get('/return?cancelled=1'));
    expect(destination(await cancelled())).toBe(`${ORIGIN}/?billing=cancelled`);
    await press(made.billing, 'pro.monthly', '/plans?from=nav#top');
    expect(destination(await cancelled())).toBe(`${ORIGIN}/plans?from=nav&billing=cancelled#top`);
  });

  test('sends a person with no account to sign in and then back to itself', async () => {
    const made = await world();
    expect(await statusFor(back(made.billing, 'cs_1', null))).toBe(401);
    const { billing } = made.shop.connect({ signInPage: '/sign-in' });
    for (const query of ['session=cs_1', 'cancelled=1']) {
      const response = await billing.fetch(get(`/return?${query}`, null));
      const returnTo = encodeURIComponent(`/billing/return?${query}`);
      expect(destination(response)).toBe(`${ORIGIN}/sign-in?returnTo=${returnTo}`);
    }
  });

  test('says processing when Stripe fails, because the person may have paid', async () => {
    const made = await world();
    const { session } = await checkOut(made, 'themes.lifetime');
    const { fetch } = watched(made.shop.standIn, () => stripeFailure(500));
    const { billing } = made.shop.connect({ fetch });
    expect(destination(await back(billing, session))).toBe(`${ORIGIN}/settings?billing=processing`);
    expect(codes(made.shop)).toEqual(['checkout-failed']);
  });
});

describe('returnTo', () => {
  test.each([
    'https://evil.test/',
    'evil.test',
    '',
    '//evil.test',
    '///evil.test',
    '/\\evil.test',
    '\\\\evil.test',
    '/a\nb',
    '/\t/evil.test',
    '/a\u007f',
    '/a\u0085',
    '/%2F%2Fevil.test',
    '/%2Fevil.test',
    '%2F%2Fevil.test',
    'https%3A%2F%2Fevil.test',
    '/%5Cevil.test',
    '/a%00',
    '/a%0d%0a',
    '/%',
    // Each is a path until the URL parser has resolved it, and then starts with two slashes.
    '/..//evil.test',
    '/.//evil.test',
    '/%2e%2e//evil.test',
    '/a/..//evil.test',
    '/..%2F%2Fevil.test',
    `/${'a'.repeat(2048)}`,
  ])('%p is refused with 400', async (returnTo) => {
    const made = await world();
    for (const path of ['/checkout', '/portal']) {
      const response = await made.billing.fetch(post(path, { price: 'pro.monthly', returnTo }));
      expect([path, response.status]).toEqual([path, 400]);
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
    expect(made.watch.made).toEqual([]);
  });

  test('of 2,048 characters is kept', async () => {
    const made = await world();
    const returnTo = `/${'a'.repeat(2047)}`;
    expect(isCheckout(destination(await press(made.billing, 'pro.monthly', returnTo)))).toBe(true);
    expect(await made.shop.record('ada')).toMatchObject({ checkout: { returnTo } });
  });

  test('keeps its query, unchecked, with billing set', async () => {
    const made = await world();
    const returnTo = '/a?next=%2F%2Fevil.test&billing=old&q=a\\b';
    await checkOut(made, 'themes.lifetime');
    expect(destination(await press(made.billing, 'themes.lifetime', returnTo))).toBe(
      `${ORIGIN}/a?next=%2F%2Fevil.test&q=a\\b&billing=owned`,
    );
  });
});

describe('the portal', () => {
  test('is the application\u2019s own, for the account\u2019s customer, and leads back', async () => {
    const made = await world();
    await createShop({ standIn: made.shop.standIn, application: 'other' });
    await checkOut(made, 'pro.monthly');
    const bodies: URLSearchParams[] = [];
    const fetch: Fetch = async (input, init) => {
      const request = new Request(input, init);
      if (new URL(request.url).pathname === '/v1/billing_portal/sessions') {
        bodies.push(new URLSearchParams(await request.clone().text()));
      }
      return made.watch.fetch(request);
    };
    const { billing } = made.shop.connect({ fetch });
    const response = await billing.fetch(post('/portal', { returnTo: '/plans?tab=1' }));
    expect(isPortal(destination(response))).toBe(true);
    const configurations = await made.shop.stripe.billingPortal.configurations.list();
    const own = configurations.data.find(({ metadata }) => metadata?.['application'] === 'shop')!;
    const { customers } = await made.shop.record('ada');
    expect(Object.fromEntries(bodies[0]!)).toEqual({
      customer: customers[0]!.id,
      configuration: own.id,
      return_url: `${ORIGIN}/plans?tab=1`,
    });
  });

  test('goes back with no outcome for an account with no customer', async () => {
    const made = await world();
    const response = await made.billing.fetch(post('/portal', { returnTo: '/plans' }));
    expect(destination(response)).toBe(`${ORIGIN}/plans`);
    expect(made.shop.standIn.requests.some(({ path }) => path.includes('portal/sessions'))).toBe(
      false,
    );
  });

  test('refreshes before it decides', async () => {
    const made = await world();
    await checkOut(made, 'pro.monthly');
    await made.billing.fetch(post('/portal', {}));
    const { facts } = await made.shop.record('ada');
    expect(facts!.sessions).toHaveLength(1);
  });
});

describe('when Stripe fails', () => {
  /** Every response and message, which must hold nothing of Stripe\u2019s or of anyone else. */
  function expectNothingTold(shop: Shop, ...responses: Response[]) {
    const told = [
      ...responses.map((response) => JSON.stringify([...response.headers])),
      ...shop.errors.map((error) => error.message),
    ].join();
    for (const secret of ['card@example.com', 'ada@example.com', 'Failed for', 'grace']) {
      expect(told).not.toContain(secret);
    }
    for (const response of responses) {
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.body).toBeNull();
    }
  }

  test.each([
    ['checkout', 'checkout-failed', 'POST /v1/checkout/sessions'],
    ['portal', 'portal-failed', 'POST /v1/billing_portal/sessions'],
  ] as const)('a %s goes back with failed, and the next one works', async (route, code, at) => {
    const made = await world();
    await made.shop.customers.ensureCustomer({ id: 'grace' });
    await made.shop.customers.ensureCustomer({ id: 'ada' });
    let failing = true;
    const fetch: Fetch = async (input, init) => {
      if (failing && requestOf(input, init) === at) return stripeFailure(500);
      return made.watch.fetch(input, init);
    };
    const { billing } = made.shop.connect({ fetch });
    const ask = () => billing.fetch(post(`/${route}`, { price: 'pro.monthly', returnTo: '/a' }));
    const failed = await ask();
    expect(destination(failed)).toBe(`${ORIGIN}/a?billing=failed`);
    expect(codes(made.shop)).toEqual([code]);
    failing = false;
    const worked = await ask();
    expect(destination(worked).startsWith(ORIGIN)).toBe(false);
    expectNothingTold(made.shop, failed, worked);
  });

  test('to make a checkout and says 500 again, the next press uses a new key', async () => {
    const made = await world();
    await made.shop.customers.ensureCustomer({ id: 'ada' });
    made.shop.standIn.failNextPost();
    const failed = await press(made.billing, 'pro.monthly');
    expect(outcome(failed)).toBe('failed');
    expect(isCheckout(destination(await press(made.billing, 'pro.monthly')))).toBe(true);
    expectNothingTold(made.shop, failed);
  });

  test.each([
    ['checkout', 'checkout-failed', '/v1/prices'],
    ['portal', 'portal-failed', '/v1/billing_portal/configurations'],
  ] as const)(
    'to answer a %s within 10 seconds, it goes back with failed',
    async (route, code, at) => {
      const made = await world();
      await made.shop.customers.ensureCustomer({ id: 'ada' });
      let hanging = true;
      const asked = Promise.withResolvers<AbortSignal>();
      const fetch: Fetch = async (input, init) => {
        const request = new Request(input, init);
        if (!hanging || new URL(request.url).pathname !== at) return made.watch.fetch(request);
        const answer = Promise.withResolvers<Response>();
        const signal = init?.signal ?? request.signal;
        signal.addEventListener('abort', () => answer.reject(signal.reason));
        asked.resolve(signal);
        return answer.promise;
      };
      const { billing } = made.shop.connect({ fetch });
      const ask = () => billing.fetch(post(`/${route}`, { price: 'pro.monthly' }));
      jest.useFakeTimers();
      try {
        const pending = ask();
        const signal = await asked.promise;
        jest.advanceTimersByTime(9999);
        expect(signal.aborted).toBe(false);
        jest.advanceTimersByTime(1);
        expect(signal.aborted).toBe(true);
        expect(outcome(await pending)).toBe('failed');
      } finally {
        jest.useRealTimers();
      }
      expect(codes(made.shop)).toEqual([code]);
      hanging = false;
      expect(destination(await ask()).startsWith(ORIGIN)).toBe(false);
    },
  );

  test('an account the application cannot give is a failure that tells nothing', async () => {
    const made = await world();
    const { billing } = made.shop.connect({
      account: () => {
        throw new Error('card@example.com');
      },
    });
    const response = await press(billing, 'pro.monthly', '/a');
    expect(destination(response)).toBe(`${ORIGIN}/a?billing=failed`);
    const way = await billing.fetch(get('/return?cancelled=1'));
    expect(way.status).toBe(500);
    expect(codes(made.shop)).toEqual(['checkout-failed', 'checkout-failed']);
    expectNothingTold(made.shop, response, way);
  });
});

describe('a one-time price named like a catalog entry', () => {
  test('is bought through the route', async () => {
    const made = await world();
    const catalog = defineCatalog({
      application: 'extra',
      currency: 'usd',
      features: ['export'],
      products: {
        kit: {
          name: 'Kit',
          taxCode: 'txcd_10302000',
          features: ['export'],
          prices: { all: once(100) },
        },
      },
    });
    await push(clientFor(made.shop.standIn.fetch), catalog);
    const { billing } = made.shop.connect({ catalog, fetch: made.watch.fetch });
    expect(isCheckout(destination(await press(billing, 'kit.all')))).toBe(true);
  });
});
