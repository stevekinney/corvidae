/** Reading Stripe, saving what was paid for, and answering from storage alone. */

import { BillingError, createBilling } from '@lostgradient/billing';
import { MemoryStorage } from '@lostgradient/storage';
import { describe, expect, test } from 'bun:test';
import {
  countedStorage,
  createShop,
  headerAccount,
  ORIGIN,
  SECRET_KEY,
  shopCatalog,
  stripeFailure,
  watched,
  WEBHOOK_SECRET,
  type Fetch,
  type Shop,
} from './billing.test-support.ts';
import { defineCatalog } from './catalog.ts';
import { createStripeStandIn } from './testing.ts';

const failureOf = (call: Promise<unknown>) =>
  call.then(
    () => 'resolved',
    (error: unknown) => error,
  );

const codes = (shop: Shop) => shop.errors.map(({ code }) => code);
const statuses = (items: { status: string }[]) => items.map(({ status }) => status);

describe('createBilling', () => {
  const catalog = shopCatalog('shop');
  const site = { origin: ORIGIN, account: headerAccount };

  test('refuses a store that cannot write conditionally', () => {
    using storage = new MemoryStorage();
    const { counted } = countedStorage(storage);
    const { conditionalBatch: _, ...without } = counted;
    const claims = {
      ...counted,
      capabilities: () => ({ ...storage.capabilities(), conditionalBatch: false }),
    };
    for (const unsupported of [without, claims]) {
      expect(() =>
        createBilling({
          ...site,
          catalog,
          storage: unsupported,
          stripe: { secretKey: SECRET_KEY, webhookSecret: WEBHOOK_SECRET },
        }),
      ).toThrow(BillingError);
    }
  });

  test('refuses a key that is not a secret or restricted one, without repeating it', () => {
    using storage = new MemoryStorage();
    const make = (secretKey: string) => () =>
      createBilling({
        ...site,
        catalog,
        storage,
        stripe: { secretKey, webhookSecret: WEBHOOK_SECRET },
      });
    for (const key of ['', 'pk_test_abc', 'sk_org_live_abc', 'sk_prod_abc', ' sk_test_abc']) {
      expect(make(key)).toThrow('The Stripe key must start with');
      try {
        make(key)();
      } catch (error) {
        if (key) expect((error as Error).message).not.toContain(key);
      }
    }
    for (const prefix of ['sk_test_', 'rk_test_', 'sk_live_', 'rk_live_']) {
      expect(make(`${prefix}abc`)).not.toThrow();
    }
  });

  test('types `has` from the catalog and rejects any other name', async () => {
    const shop = await createShop();
    expect(await shop.billing.has('ada', 'export')).toBe(false);
    // @ts-expect-error The catalog has no such feature.
    const unknown = shop.billing.has('ada', 'teleport');
    expect(await failureOf(unknown)).toMatchObject({ code: 'invalid-input' });
  });
});

describe('refresh', () => {
  test('makes no request and writes nothing for an account with no customer', async () => {
    const shop = await createShop();
    const { fetch, requests } = watched(shop.standIn);
    const { counted, calls } = countedStorage(shop.storage);
    const summary = await shop.connect({ fetch, storage: counted }).billing.refresh('ada');
    expect(summary).toEqual({
      plan: null,
      purchases: [],
      grants: [],
      features: [],
      checkedAt: null,
    });
    expect([requests, calls]).toEqual([[], ['get']]);
  });

  test('reads every page of subscriptions, sessions and charges', async () => {
    const shop = await createShop();
    for (let index = 0; index < 101; index += 1) {
      await shop.buy('ada', 'pro.monthly');
      await shop.buy('ada', 'themes.lifetime');
    }
    await shop.billing.refresh('ada');
    const { facts } = await shop.record('ada');
    expect(facts!.subscriptions).toHaveLength(101);
    expect(facts!.sessions).toHaveLength(202);
    expect(facts!.sessions.filter(({ charge }) => charge?.status === 'succeeded')).toHaveLength(
      101,
    );
  });

  test("keeps only completed sessions, without Stripe's status filter", async () => {
    const shop = await createShop();
    const open = await shop.buy('ada', 'themes.lifetime', { complete: false });
    const paid = await shop.buy('ada', 'themes.lifetime');
    const { fetch, requests } = watched(shop.standIn);
    await shop.connect({ fetch }).billing.refresh('ada');
    const { facts } = await shop.record('ada');
    expect(facts!.sessions.map(({ id }) => id)).toEqual([paid.session]);
    expect(facts!.sessions.map(({ id }) => id)).not.toContain(open.session);
    const lists = requests.filter((request) => request.includes('/v1/checkout/sessions'));
    expect(lists).toHaveLength(1);
    expect(lists[0]).not.toContain('status');
  });

  test('records the charge that paid, after one that failed', async () => {
    const shop = await createShop();
    const { charge } = await shop.buy('ada', 'themes.lifetime', { declinedFirst: true });
    await shop.billing.refresh('ada');
    const [session] = await shop.sessions('ada');
    expect(session!.charge).toEqual({
      id: charge,
      status: 'succeeded',
      refunded: false,
      disputes: [],
    });
  });

  test('reads each dispute, and each first invoice not yet known to be paid', async () => {
    const shop = await createShop();
    const theme = await shop.buy('ada', 'themes.lifetime');
    const dispute = shop.standIn.openDispute(theme.charge);
    const slow = await shop.buy('ada', 'pro.monthly', { payment: 'processing' });
    const { fetch, requests } = watched(shop.standIn);
    const { billing } = shop.connect({ fetch });
    const invoices = () => requests.filter((request) => request.includes('/v1/invoices/'));

    expect(await billing.refresh('ada')).toMatchObject({ plan: { status: 'processing' } });
    expect(invoices()).toHaveLength(1);
    expect(requests.filter((request) => request.includes('/v1/disputes'))).toHaveLength(1);
    const read = await shop.sessions('ada');
    expect(read.at(-1)!.charge!.disputes).toEqual([{ id: dispute, status: 'needs_response' }]);

    shop.standIn.settlePayment(slow.session, 'succeeded');
    expect(await billing.refresh('ada')).toMatchObject({ plan: { status: 'active' } });
    expect(invoices()).toHaveLength(2);
    // Once known to be paid, it is not read again, even after the subscription is canceled.
    shop.standIn.endSubscription(slow.subscription);
    await billing.refresh('ada');
    expect(invoices()).toHaveLength(2);
    expect(await shop.record('ada')).toMatchObject({
      facts: { subscriptions: [{ status: 'canceled' }] },
    });
  });

  test('saves what it read in one write', async () => {
    const shop = await createShop();
    await shop.buy('ada', 'themes.lifetime');
    await shop.buy('ada', 'pro.monthly');
    const { counted, calls } = countedStorage(shop.storage);
    await shop.connect({ storage: counted }).billing.refresh('ada');
    expect(calls.filter((call) => call !== 'get')).toEqual(['conditionalBatch']);
  });

  test('has and summary read storage only', async () => {
    const shop = await createShop();
    await shop.buy('ada', 'themes.lifetime');
    await shop.billing.refresh('ada');
    const { fetch, requests } = watched(shop.standIn);
    const { counted, calls } = countedStorage(shop.storage);
    const { billing } = shop.connect({ fetch, storage: counted });
    expect(await billing.has('ada', 'themes')).toBe(true);
    expect(await billing.summary('ada')).toMatchObject({ features: ['themes'] });
    expect([requests, calls]).toEqual([[], ['get', 'get']]);
  });

  test('gives an existing buyer a feature added to a product, with no new request', async () => {
    const shop = await createShop();
    await shop.buy('ada', 'themes.lifetime');
    await shop.billing.refresh('ada');
    const more = defineCatalog({
      ...shop.catalog,
      products: {
        ...shop.catalog.products,
        themes: { ...shop.catalog.products.themes, features: ['themes', 'export'] },
      },
    });
    const requests = shop.standIn.requests.length;
    const { billing } = shop.connect({ catalog: more });
    expect(await billing.has('ada', 'export')).toBe(true);
    expect(await shop.billing.has('ada', 'export')).toBe(false);
    expect(shop.standIn.requests.length).toBe(requests);
  });

  test('gives it again when a removed product is put back, with no new request', async () => {
    const shop = await createShop();
    await shop.buy('ada', 'themes.lifetime');
    await shop.billing.refresh('ada');
    const { themes: _, ...others } = shop.catalog.products;
    const without = defineCatalog({ ...shop.catalog, products: others });
    const requests = shop.standIn.requests.length;
    const removed = shop.connect({ catalog: without }).billing;
    expect(await removed.has('ada', 'themes')).toBe(false);
    expect(await removed.summary('ada')).toMatchObject({ purchases: [] });
    expect(await shop.billing.has('ada', 'themes')).toBe(true);
    expect(shop.standIn.requests.length).toBe(requests);
  });

  test('keeps the features of a product whose price the catalog dropped', async () => {
    const shop = await createShop();
    await shop.buy('ada', 'pro.yearly');
    const { pro } = shop.catalog.products;
    const dropped = defineCatalog({
      ...shop.catalog,
      products: {
        ...shop.catalog.products,
        pro: { ...pro, prices: { monthly: pro.prices.monthly } },
      },
    });
    const summary = await shop.connect({ catalog: dropped }).billing.refresh('ada');
    expect(summary.features).toEqual(['export', 'priority']);
    expect(summary.plan).toMatchObject({ price: { amount: 12_000, interval: 'yearly' } });
  });

  test('takes the product from the price a subscriber moved to', async () => {
    const shop = await createShop();
    const bought = await shop.buy('ada', 'basic.monthly');
    const yearly = await shop.priceId('pro.yearly');
    shop.standIn.switchSubscription(bought.subscription, yearly.id);
    const summary = await shop.billing.refresh('ada');
    expect(summary.plan).toMatchObject({ product: 'pro', price: { amount: 12_000 } });
  });

  test('says when a subscription set to end will', async () => {
    const shop = await createShop();
    const bought = await shop.buy('ada', 'pro.monthly');
    shop.standIn.endSubscription(bought.subscription, { atPeriodEnd: true });
    const summary = await shop.billing.refresh('ada');
    const end = new Date(shop.clock.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    expect(summary.plan).toMatchObject({ status: 'ending', endsAt: end });
    shop.clock.advance(30 * 24 * 60 * 60 * 1000);
    expect(await shop.billing.has('ada', 'export')).toBe(false);
  });

  test('buying again after cancelling: the new subscription is the plan', async () => {
    const shop = await createShop();
    const first = await shop.buy('ada', 'pro.monthly');
    shop.standIn.endSubscription(first.subscription);
    await shop.billing.refresh('ada');
    shop.clock.advance(60_000);
    await shop.buy('ada', 'basic.monthly');
    const summary = await shop.billing.refresh('ada');
    expect(summary.plan).toMatchObject({ product: 'basic', status: 'active' });
    expect(summary.features).toEqual(['export']);
    expect(codes(shop)).toEqual([]);
  });

  test('two live at once: both give features, and only refresh reports it', async () => {
    const shop = await createShop();
    await shop.buy('ada', 'pro.monthly');
    shop.clock.advance(60_000);
    await shop.buy('ada', 'basic.monthly');
    const summary = await shop.billing.refresh('ada');
    expect(summary.plan).toMatchObject({ product: 'basic' });
    expect(summary.features).toEqual(['export', 'priority']);
    expect(shop.errors.map(({ code, accountId }) => [code, accountId])).toEqual([
      ['multiple-subscriptions', 'ada'],
    ]);
    await shop.billing.summary('ada');
    await shop.billing.has('ada', 'export');
    expect(codes(shop)).toEqual(['multiple-subscriptions']);
  });

  test('keeps a purchase owned after a partial refund', async () => {
    const shop = await createShop();
    const theme = await shop.buy('ada', 'themes.lifetime');
    await shop.billing.refresh('ada');
    shop.standIn.refund(theme.charge, 500);
    expect(await shop.billing.refresh('ada')).toMatchObject({
      purchases: [{ status: 'owned' }],
      features: ['themes'],
    });
  });

  test('changes nothing when a subscription payment is refunded', async () => {
    const shop = await createShop();
    const plan = await shop.buy('ada', 'pro.monthly');
    const renewal = shop.standIn.renewSubscription(plan.subscription);
    const before = await shop.billing.refresh('ada');
    shop.standIn.refund(plan.charge);
    shop.standIn.refund(renewal.charge);
    expect(await shop.billing.refresh('ada')).toEqual(before);
    expect(before).toMatchObject({ plan: { status: 'active' }, purchases: [] });
  });

  test('leaves the last facts in place when any request fails', async () => {
    const shop = await createShop();
    const gone = await shop.buy('ada', 'themes.lifetime');
    shop.standIn.openDispute(gone.charge, 'won');
    await shop.buy('ada', 'pro.monthly', { payment: 'processing' });
    await shop.billing.refresh('ada');
    shop.standIn.deleteCustomer(gone.customer);
    await shop.billing.refresh('ada');
    const theme = await shop.buy('ada', 'themes.lifetime');
    shop.standIn.openDispute(theme.charge, 'won');
    await shop.buy('ada', 'basic.monthly', { payment: 'processing' });

    // What one refresh asks, on a copy of the store.
    const before = await shop.storage.get(shop.keys.account('ada'));
    const copy = new MemoryStorage();
    await copy.put(shop.keys.account('ada'), before!);
    const all = watched(shop.standIn);
    await shop.connect({ storage: copy, fetch: all.fetch }).billing.refresh('ada');
    const kinds = new Set(all.requests.map((request) => request.split('?')[0]!.split(' ')[1]!));
    // The new customer and its three lists, then both customers' objects read by id.
    for (const path of [
      '/v1/customers/',
      '/v1/subscriptions',
      '/v1/checkout/sessions',
      '/v1/charges',
      '/v1/charges/',
      '/v1/disputes',
      '/v1/invoices/',
    ]) {
      expect([...kinds].some((kind) => kind.startsWith(path))).toBe(true);
    }

    for (const failing of all.requests) {
      const { fetch } = watched(shop.standIn, (request) =>
        request === failing ? stripeFailure(500) : undefined,
      );
      const refused = await failureOf(shop.connect({ fetch }).billing.refresh('ada'));
      expect([failing, refused]).toMatchObject([failing, { code: 'stripe-failed' }]);
      expect(await shop.storage.get(shop.keys.account('ada'))).toEqual(before);
      expect(await shop.billing.has('ada', 'themes')).toBe(true);
    }
  });
});

describe('a deleted customer', () => {
  test('ends its subscription and keeps its one-time purchases', async () => {
    const shop = await createShop();
    const theme = await shop.buy('ada', 'themes.lifetime');
    await shop.buy('ada', 'pro.monthly');
    await shop.billing.refresh('ada');
    shop.standIn.deleteCustomer(theme.customer);
    const summary = await shop.billing.refresh('ada');
    expect(summary.plan?.status).toBe('ended');
    expect(statuses(summary.purchases)).toEqual(['owned']);
    expect(summary.features).toEqual(['themes']);
    expect(await shop.record('ada')).toMatchObject({
      customers: [{ id: theme.customer, deleted: true }],
    });
    expect(codes(shop)).toEqual([]);
  });

  test('keeps a field changed while what it had was being read', async () => {
    const shop = await createShop();
    const theme = await shop.buy('ada', 'themes.lifetime');
    shop.standIn.openDispute(theme.charge, 'won');
    await shop.buy('ada', 'pro.monthly', { payment: 'processing' });
    await shop.billing.refresh('ada');
    shop.standIn.deleteCustomer(theme.customer);
    await shop.billing.refresh('ada');
    /** Writes `note` on the subscription, each session, the invoice, the charge and the dispute. */
    async function annotate(note: string) {
      const record = await shop.record('ada');
      const noted = <Saved extends object>(saved: Saved) => ({ ...saved, note });
      const sessions = record.facts!.sessions.map((session) =>
        noted({
          ...session,
          firstInvoice: session.firstInvoice && noted(session.firstInvoice),
          charge:
            session.charge &&
            noted({ ...session.charge, disputes: session.charge.disputes.map(noted) }),
        }),
      );
      const subscriptions = record.facts!.subscriptions.map(noted);
      const facts = { ...record.facts!, sessions, subscriptions };
      await shop.put(shop.keys.account('ada'), { ...record, facts });
    }
    await annotate('old');
    let changed = false;
    const fetch: Fetch = async (input, init) => {
      if (!changed) {
        changed = true;
        await annotate('new');
      }
      return shop.standIn.fetch(input, init);
    };
    await shop.connect({ fetch }).billing.refresh('ada');
    const saved = JSON.stringify(await shop.record('ada'));
    expect(changed).toBe(true);
    expect(saved).not.toContain('"old"');
    expect(saved.split('"new"')).toHaveLength(7);
  });

  test('keeps the old purchases when the account buys again', async () => {
    const shop = await createShop();
    const theme = await shop.buy('ada', 'themes.lifetime');
    await shop.billing.refresh('ada');
    shop.standIn.deleteCustomer(theme.customer);
    await shop.billing.refresh('ada');
    const again = await shop.buy('ada', 'pro.monthly');
    expect(again.customer).not.toBe(theme.customer);
    const summary = await shop.billing.refresh('ada');
    expect(statuses(summary.purchases)).toEqual(['owned']);
    expect(summary.features).toEqual(['export', 'themes', 'priority']);
  });

  test('sees a refund and a dispute made after the deletion', async () => {
    const shop = await createShop();
    const first = await shop.buy('ada', 'themes.lifetime');
    shop.clock.advance(60_000);
    const second = await shop.buy('ada', 'themes.lifetime');
    await shop.billing.refresh('ada');
    shop.standIn.deleteCustomer(first.customer);
    await shop.billing.refresh('ada');
    shop.standIn.openDispute(first.charge);
    const purchases = async () => {
      const summary = await shop.billing.refresh('ada');
      return statuses(summary.purchases);
    };
    expect(await purchases()).toEqual(['owned', 'disputed']);
    shop.standIn.refund(second.charge);
    expect(await purchases()).toEqual(['refunded', 'disputed']);
    expect(await shop.billing.has('ada', 'themes')).toBe(false);
  });

  test('keeps the last state of a charge Stripe no longer has, and reports it', async () => {
    const shop = await createShop();
    const theme = await shop.buy('ada', 'themes.lifetime');
    const other = await shop.buy('ada', 'themes.lifetime');
    await shop.billing.refresh('ada');
    shop.standIn.deleteCustomer(theme.customer);
    shop.standIn.refund(other.charge);
    const { fetch } = watched(shop.standIn, (request) =>
      request === `GET /v1/charges/${theme.charge}`
        ? stripeFailure(404, 'resource_missing')
        : undefined,
    );
    const summary = await shop.connect({ fetch }).billing.refresh('ada');
    expect(statuses(summary.purchases).toSorted()).toEqual(['owned', 'refunded']);
    expect(shop.errors.map(({ code, accountId }) => [code, accountId])).toEqual([
      ['charge-unavailable', 'ada'],
    ]);
  });

  for (const [what, path] of [
    ['disputes', '/v1/disputes'],
    ['a first invoice', '/v1/invoices/'],
  ] as const) {
    test(`keeps the last state of ${what} Stripe no longer has`, async () => {
      const shop = await createShop();
      const theme = await shop.buy('ada', 'themes.lifetime');
      shop.standIn.openDispute(theme.charge, 'won');
      await shop.buy('ada', 'pro.monthly', { payment: 'processing' });
      await shop.billing.refresh('ada');
      const before = await shop.sessions('ada');
      shop.standIn.deleteCustomer(theme.customer);
      const { fetch } = watched(shop.standIn, (request) =>
        request.includes(path) ? stripeFailure(404, 'resource_missing') : undefined,
      );
      await shop.connect({ fetch }).billing.refresh('ada');
      expect(await shop.sessions('ada')).toEqual(before);
      expect(codes(shop)).toEqual(['charge-unavailable']);
    });
  }

  test('reads a first invoice not yet paid by id', async () => {
    const shop = await createShop();
    const slow = await shop.buy('ada', 'pro.monthly', { payment: 'processing' });
    await shop.billing.refresh('ada');
    shop.standIn.deleteCustomer(slow.customer);
    shop.standIn.settlePayment(slow.session, 'succeeded');
    await shop.billing.refresh('ada');
    const [session] = await shop.sessions('ada');
    expect(session!.firstInvoice).toEqual({ id: slow.invoice, paid: true });
  });
});

describe('malformed input', () => {
  const record = { version: 1, customers: [], customerRequest: null, attemptedAt: null };
  const unreadable: [string, string | Uint8Array][] = [
    ['not JSON', 'nonsense'],
    ['not UTF-8', new Uint8Array([0x22, 0xff, 0x22])],
    ['an unknown version', JSON.stringify({ ...record, version: 2, facts: null, grants: [] })],
    ['a missing field', JSON.stringify({ ...record, facts: null })],
    ['a wrong type', JSON.stringify({ ...record, customers: {}, facts: null, grants: [] })],
  ];

  for (const [what, stored] of unreadable) {
    test(`a stored record with ${what} is refused and not overwritten`, async () => {
      const shop = await createShop();
      const key = shop.keys.account('ada');
      const bytes = typeof stored === 'string' ? new TextEncoder().encode(stored) : stored;
      await shop.storage.put(key, bytes);
      const { billing, customers } = shop;
      for (const call of [
        () => billing.has('ada', 'export'),
        () => billing.summary('ada'),
        () => billing.refresh('ada'),
        () => customers.ensureCustomer({ id: 'ada' }),
      ]) {
        expect(await failureOf(call())).toMatchObject({ code: 'invalid-record' });
      }
      expect(shop.errors.map(({ code, accountId }) => [code, accountId])).toEqual(
        Array.from({ length: 4 }, () => ['invalid-record', 'ada']),
      );
      expect(await shop.storage.get(key)).toEqual(bytes);
    });
  }

  /** A stored record with every time field set, to the value given for one of them. */
  function timed(field: string, value: number) {
    const at = (name: string) => (name === field ? value : 0);
    return {
      version: 1,
      customers: [],
      customerRequest: { idempotencyKey: 'key', email: null, startedAt: at('startedAt') },
      attemptedAt: at('attemptedAt'),
      facts: {
        readNumber: 1,
        readStartedAt: at('readStartedAt'),
        subscriptions: [
          {
            id: 'sub_1',
            customer: 'cus_1',
            product: 'pro',
            amount: 1200,
            currency: 'usd',
            interval: 'monthly',
            status: 'active',
            createdAt: at('subscription createdAt'),
            periodEndsAt: at('periodEndsAt'),
            endsAt: at('endsAt'),
            endedAt: at('endedAt'),
          },
        ],
        sessions: [
          {
            id: 'cs_1',
            customer: 'cus_1',
            price: 'themes.lifetime',
            createdAt: at('session createdAt'),
            subscription: null,
            firstInvoice: null,
            charge: null,
            hook: 'not-due',
          },
        ],
      },
      grants: [{ id: 'grant_1', feature: 'export', reason: '', expiresAt: at('expiresAt') }],
    };
  }

  /** The furthest a `Date` reaches from 1970, either way. */
  const FURTHEST = 8.64e15;
  const TIME_FIELDS = [
    'startedAt',
    'attemptedAt',
    'readStartedAt',
    'subscription createdAt',
    'periodEndsAt',
    'endsAt',
    'endedAt',
    'session createdAt',
    'expiresAt',
  ];

  for (const field of TIME_FIELDS) {
    test(`a stored ${field} no date can hold is refused as an invalid record`, async () => {
      const shop = await createShop();
      for (const value of [FURTHEST + 1, -FURTHEST - 1]) {
        await shop.put(shop.keys.account('ada'), timed(field, value));
        expect(await failureOf(shop.billing.has('ada', 'export'))).toMatchObject({
          name: 'BillingError',
          code: 'invalid-record',
        });
      }
      for (const value of [FURTHEST, -FURTHEST]) {
        await shop.put(shop.keys.account('ada'), timed(field, value));
        expect(await failureOf(shop.billing.has('ada', 'export'))).toBe('resolved');
      }
    });
  }

  /** What `refresh` reports, and that neither `has` nor `summary` reports anything. */
  async function reportedByRefresh(shop: Shop) {
    const summary = await shop.billing.refresh('ada');
    const reported = codes(shop);
    await shop.billing.summary('ada');
    await shop.billing.has('ada', 'export');
    expect(codes(shop)).toEqual(reported);
    return { summary, reported };
  }

  test('a product the catalog does not have is saved and gives nothing', async () => {
    const shop = await createShop();
    await shop.buy('ada', 'themes.lifetime');
    await shop.buy('ada', 'basic.monthly');
    const { themes: _, basic: __, ...others } = shop.catalog.products;
    const without = defineCatalog({ ...shop.catalog, products: others });
    const narrow = { ...shop, billing: shop.connect({ catalog: without }).billing };
    const { summary, reported } = await reportedByRefresh(narrow);
    expect(reported).toEqual(['unknown-product', 'unknown-product']);
    expect(summary).toMatchObject({ plan: null, purchases: [], features: [] });
    const { facts } = await shop.record('ada');
    expect([facts!.sessions.length, facts!.subscriptions.length]).toEqual([2, 1]);
  });

  test("a subscription moved to a price that is not this application's gives nothing", async () => {
    const shop = await createShop();
    const bought = await shop.buy('ada', 'pro.monthly');
    const product = await shop.stripe.products.create({ name: 'Elsewhere' });
    const price = await shop.stripe.prices.create({
      product: product.id,
      currency: 'usd',
      unit_amount: 1,
      recurring: { interval: 'month' },
      metadata: { application: 'other', product: 'pro' },
    });
    shop.standIn.switchSubscription(bought.subscription, price.id);
    const { summary, reported } = await reportedByRefresh(shop);
    expect(reported).toEqual(['unknown-product']);
    expect(summary).toMatchObject({ plan: null, features: [] });
  });

  const foreign = [
    ['missing', {}],
    ['for another application', { application: 'other', account: 'ada', price: 'pro.monthly' }],
    ['for another account', { application: 'shop', account: 'grace', price: 'pro.monthly' }],
  ] as const;

  for (const [how, metadata] of foreign) {
    for (const object of ['customer', 'subscription', 'session'] as const) {
      test(`a ${object} whose metadata is ${how} is not saved`, async () => {
        const shop = await createShop();
        const bought = await shop.buy('ada', 'pro.monthly');
        shop.standIn.setMetadata(bought[object], { ...metadata });
        const { summary, reported } = await reportedByRefresh(shop);
        expect(reported).toEqual(['foreign-object']);
        expect(summary.features).toEqual([]);
        const { facts } = await shop.record('ada');
        const saved = [facts!.subscriptions.length, facts!.sessions.length];
        expect(saved).toEqual(
          object === 'customer' ? [0, 0] : object === 'subscription' ? [0, 1] : [1, 0],
        );
      });
    }
  }

  test('a session with no price in its metadata is not saved', async () => {
    const shop = await createShop();
    const bought = await shop.buy('ada', 'themes.lifetime');
    shop.standIn.setMetadata(bought.session, { application: 'shop', account: 'ada' });
    const { reported } = await reportedByRefresh(shop);
    expect(reported).toEqual(['foreign-object']);
    expect(await shop.sessions('ada')).toEqual([]);
  });

  test('an unknown subscription status is a payment problem, and is reported', async () => {
    const shop = await createShop();
    const bought = await shop.buy('ada', 'pro.monthly');
    shop.standIn.setSubscriptionStatus(bought.subscription, 'on_hold');
    const { summary, reported } = await reportedByRefresh(shop);
    expect(reported).toEqual(['unknown-status']);
    expect([summary.plan?.status, summary.features]).toEqual(['payment-problem', []]);
  });

  test('an unknown dispute status is treated as open, and is reported', async () => {
    const shop = await createShop();
    const bought = await shop.buy('ada', 'themes.lifetime');
    shop.standIn.openDispute(bought.charge, 'invented');
    const { summary, reported } = await reportedByRefresh(shop);
    expect(reported).toEqual(['unknown-status']);
    expect([statuses(summary.purchases), summary.features]).toEqual([['disputed'], []]);
  });

  const accounts = [
    ['empty', ''],
    ['over 256 bytes of UTF-8', 'é'.repeat(129)],
    ['not valid Unicode', 'ada\ud800'],
  ] as const;

  for (const [what, accountId] of accounts) {
    test(`an account id that is ${what} is refused before any read or write`, async () => {
      const shop = await createShop();
      const { counted, calls } = countedStorage(shop.storage);
      const { fetch, requests } = watched(shop.standIn);
      const { billing, customers } = shop.connect({ storage: counted, fetch });
      for (const call of [
        () => billing.has(accountId, 'export'),
        () => billing.summary(accountId),
        () => billing.refresh(accountId),
        () => customers.ensureCustomer({ id: accountId }),
      ]) {
        expect(await failureOf(call())).toMatchObject({ code: 'invalid-input' });
      }
      expect([calls, requests]).toEqual([[], []]);
    });
  }

  test('an account id of exactly 256 bytes, with any character, works', async () => {
    const shop = await createShop();
    const accountId = `a:/ ${'é'.repeat(126)}`;
    expect(new TextEncoder().encode(accountId).byteLength).toBe(256);
    await shop.buy(accountId, 'themes.lifetime');
    expect(await shop.billing.refresh(accountId)).toMatchObject({ features: ['themes'] });
    expect(await shop.keysUnder(shop.keys.account(accountId))).toHaveLength(1);
  });
});

describe('onError', () => {
  test('gets no key, email address or Stripe object', async () => {
    const shop = await createShop();
    await shop.customers.ensureCustomer({ id: 'ada', email: 'card@example.com' });
    const bought = await shop.buy('ada', 'pro.monthly');
    shop.standIn.setSubscriptionStatus(bought.subscription, 'card@example.com');
    shop.standIn.openDispute(bought.charge, 'card@example.com');
    const theme = await shop.buy('ada', 'themes.lifetime');
    shop.standIn.openDispute(theme.charge, 'card@example.com');
    shop.standIn.setMetadata(bought.session, { account: 'card@example.com' });
    await shop.billing.refresh('ada');
    await shop.put(shop.keys.account('grace'), 'card@example.com');
    await failureOf(shop.billing.summary('grace'));
    expect(new Set(codes(shop))).toEqual(
      new Set(['foreign-object', 'unknown-status', 'invalid-record']),
    );
    for (const error of shop.errors) {
      expect(error).toBeInstanceOf(BillingError);
      expect(Object.keys(error).toSorted()).toEqual(['accountId', 'code', 'name']);
      expect(error.cause).toBeUndefined();
      expect(error.message).not.toContain('@');
      expect(error.message).not.toContain(SECRET_KEY);
    }
  });

  for (const [how, onError] of [
    [
      'throws',
      () => {
        throw new Error('handler');
      },
    ],
    ['rejects', () => Promise.reject(new Error('handler'))],
  ] as const) {
    test(`a handler that ${how} changes no result`, async () => {
      const shop = await createShop({ onError: onError });
      await shop.buy('ada', 'pro.monthly');
      await shop.buy('ada', 'basic.monthly');
      const summary = await shop.billing.refresh('ada');
      expect(summary.features).toEqual(['export', 'priority']);
      expect(codes(shop)).toEqual(['multiple-subscriptions']);
      await shop.put(shop.keys.account('grace'), 'nonsense');
      expect(await failureOf(shop.billing.summary('grace'))).toMatchObject({
        code: 'invalid-record',
      });
    });
  }
});

describe('stored records', () => {
  test('are exactly those of the contract', async () => {
    const standIn = createStripeStandIn({ now: () => Date.UTC(2027, 0, 1) });
    const shop = await createShop({ standIn });
    const theme = await shop.buy('a b', 'themes.lifetime');
    const dispute = shop.standIn.openDispute(theme.charge, 'won');
    const pro = await shop.buy('a b', 'pro.monthly');
    await shop.billing.refresh('a b');
    const time = Date.UTC(2027, 0, 1);
    const prefix = 'billing:v1:shop:test:';
    expect(await shop.keysUnder(prefix)).toEqual([
      `${prefix}account:a%20b`,
      `${prefix}attempt:001798761600000:a%20b`,
      `${prefix}customer:${theme.customer}`,
    ]);
    expect(await shop.read<unknown>(`${prefix}account:a%20b`)).toStrictEqual({
      version: 1,
      customers: [{ id: theme.customer, deleted: false }],
      customerRequest: null,
      attemptedAt: time,
      facts: {
        readNumber: 1,
        readStartedAt: time,
        subscriptions: [
          {
            id: pro.subscription,
            customer: theme.customer,
            product: 'pro',
            amount: 1200,
            currency: 'usd',
            interval: 'monthly',
            status: 'active',
            createdAt: time,
            periodEndsAt: time + 30 * 24 * 60 * 60 * 1000,
            endsAt: null,
            endedAt: null,
            nextAmount: null,
          },
        ],
        sessions: [
          {
            id: pro.session,
            customer: theme.customer,
            price: 'pro.monthly',
            createdAt: time,
            subscription: pro.subscription,
            firstInvoice: { id: pro.invoice, paid: true },
            charge: null,
            hook: 'done',
            total: 1200,
          },
          {
            id: theme.session,
            customer: theme.customer,
            price: 'themes.lifetime',
            createdAt: time,
            subscription: null,
            firstInvoice: null,
            charge: {
              id: theme.charge,
              status: 'succeeded',
              refunded: false,
              disputes: [{ id: dispute, status: 'won' }],
            },
            hook: 'done',
            total: 2500,
          },
        ],
      },
      grants: [],
    });
    const pointer = { version: 1, account: 'a b' };
    expect(await shop.read<unknown>(`${prefix}customer:${theme.customer}`)).toStrictEqual(pointer);
    expect(await shop.read<unknown>(`${prefix}attempt:001798761600000:a%20b`)).toStrictEqual(
      pointer,
    );
  });

  test('hold the request for a customer while it is being made, and nothing else', async () => {
    const shop = await createShop();
    const { fetch } = watched(shop.standIn, () => stripeFailure(500));
    const { customers } = shop.connect({ fetch });
    await failureOf(customers.ensureCustomer({ id: 'ada', email: 'ada@example.com' }));
    expect(await shop.read<unknown>('billing:v1:shop:test:account:ada')).toStrictEqual({
      version: 1,
      customers: [],
      customerRequest: {
        idempotencyKey: expect.any(String),
        email: 'ada@example.com',
        startedAt: Date.UTC(2027, 0, 1),
      },
      attemptedAt: null,
      facts: null,
      grants: [],
    });
    expect(await shop.attemptKeys()).toEqual([]);
  });

  test('hold the checkout saved by a press, with exactly its fields', async () => {
    const shop = await createShop();
    await shop.billing.fetch(
      new Request(`${ORIGIN}/billing/checkout`, {
        method: 'POST',
        headers: { 'sec-fetch-site': 'same-origin', 'x-account': 'ada' },
        body: new URLSearchParams({ price: 'themes.lifetime', returnTo: '/a' }),
      }),
    );
    const { checkout, customers } = await shop.record('ada');
    expect(checkout).toStrictEqual({
      price: 'themes.lifetime',
      stripePrice: expect.stringMatching(/^price_/),
      customer: customers[0]!.id,
      idempotencyKey: expect.any(String),
      startedAt: Date.UTC(2027, 0, 1),
      returnTo: '/a',
      session: expect.stringMatching(/^cs_/),
    });
  });

  test('hold a purchase that is not paid as not due', async () => {
    const shop = await createShop();
    await shop.buy('ada', 'themes.lifetime', { payment: 'processing' });
    await shop.billing.refresh('ada');
    expect(await shop.record('ada')).toMatchObject({ facts: { sessions: [{ hook: 'not-due' }] } });
  });

  test('keep a field a later version wrote', async () => {
    const shop = await createShop();
    await shop.buy('ada', 'themes.lifetime');
    await shop.billing.refresh('ada');
    const record = await shop.record('ada');
    const later = {
      ...record,
      closedAt: 5,
      customers: record.customers.map((customer) => ({ ...customer, note: 'kept' })),
      facts: {
        ...record.facts,
        sessions: record.facts!.sessions.map((session) => ({ ...session, returnTo: '/a' })),
      },
    };
    await shop.put(shop.keys.account('ada'), later);
    await shop.billing.refresh('ada');
    expect(await shop.record('ada')).toMatchObject({
      closedAt: 5,
      customers: [{ note: 'kept' }],
      facts: { readNumber: 2, sessions: [{ returnTo: '/a' }] },
    });
  });

  /** An account with a disputed theme pack and a slow subscription, read once. */
  async function withNestedFacts() {
    const shop = await createShop();
    const theme = await shop.buy('ada', 'themes.lifetime');
    shop.standIn.openDispute(theme.charge, 'won');
    await shop.buy('ada', 'pro.monthly', { payment: 'processing' });
    await shop.billing.refresh('ada');
    return shop;
  }

  /** Rewrites each saved charge, first invoice and dispute, as a later version might have. */
  async function rewriteNested(shop: Shop, change: (saved: { id: string }) => object) {
    const record = await shop.record('ada');
    const sessions = record.facts!.sessions.map((session) => ({
      ...session,
      firstInvoice: session.firstInvoice && change(session.firstInvoice),
      charge: session.charge && {
        ...change(session.charge),
        disputes: session.charge.disputes.map(change),
      },
    }));
    await shop.put(shop.keys.account('ada'), { ...record, facts: { ...record.facts, sessions } });
  }

  test('keep a field a later version wrote in a charge, a first invoice and a dispute', async () => {
    const shop = await withNestedFacts();
    await rewriteNested(shop, (saved) => ({ ...saved, note: 'kept' }));
    await shop.billing.refresh('ada');
    expect(await shop.record('ada')).toMatchObject({
      facts: {
        readNumber: 2,
        sessions: [
          { firstInvoice: { note: 'kept', paid: false } },
          { charge: { note: 'kept', disputes: [{ note: 'kept', status: 'won' }] } },
        ],
      },
    });
  });

  test('start a charge, a first invoice or a dispute of another id fresh', async () => {
    const shop = await withNestedFacts();
    await rewriteNested(shop, (saved) => ({ ...saved, id: `old_${saved.id}`, note: 'old' }));
    await shop.billing.refresh('ada');
    expect(JSON.stringify(await shop.record('ada'))).not.toContain('old');
  });

  test('of two applications, and of test and live, are never seen by each other', async () => {
    const storage = new MemoryStorage();
    const liveKey = SECRET_KEY.replace('_test_', '_live_');
    const shop = await createShop({ storage });
    const other = await createShop({ storage, application: 'other' });
    const live = await createShop({ storage, secretKey: liveKey });
    await shop.buy('ada', 'themes.lifetime');
    await shop.billing.refresh('ada');
    for (const elsewhere of [other, live]) {
      const summary = await elsewhere.billing.refresh('ada');
      expect([summary.features, summary.checkedAt]).toEqual([[], null]);
    }
    await other.buy('ada', 'pro.monthly');
    await other.billing.refresh('ada');
    await live.buy('ada', 'basic.monthly');
    await live.billing.refresh('ada');
    expect(await shop.billing.summary('ada')).toMatchObject({ features: ['themes'] });
    expect(await other.billing.summary('ada')).toMatchObject({ features: ['export', 'priority'] });
    expect(await live.billing.summary('ada')).toMatchObject({ features: ['export'] });
    expect(await shop.keysUnder('billing:v1:shop:live:account:')).toHaveLength(1);
  });
});
