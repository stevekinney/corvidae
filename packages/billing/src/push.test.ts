import { beforeAll, describe, expect, test } from 'bun:test';
import type Stripe from 'stripe';
import { defineCatalog, monthly, once, type Catalog } from './catalog.ts';
import {
  after,
  before,
  clientFor,
  createStripeStandIn,
  push,
  readState,
  SECRET_KEY,
} from './push.test-support.ts';
import { planPush, PushRefusedError } from './push.ts';
import type { StripeStandIn } from './testing.ts';

const writes = (standIn: StripeStandIn) =>
  standIn.requests.filter((request) => request.method === 'POST');

/** The kind of write a request is, in the words of AC4. */
function kindOf(path: string, body: string): string {
  if (path === '/v1/products') return 'create product';
  if (path === '/v1/prices') {
    return body.includes('transfer_lookup_key')
      ? 'create price with lookup key transfer'
      : 'create price';
  }
  if (path.startsWith('/v1/prices/')) return 'archive price';
  if (path.startsWith('/v1/products/')) {
    if (body.includes('default_price')) return 'set default price';
    return body === 'active=false' ? 'archive product' : 'update product';
  }
  return path === '/v1/billing_portal/configurations'
    ? 'create portal configuration'
    : 'update portal configuration';
}

/** How a run is stopped at one of its writes. */
type Fault = 'stopped before' | 'stopped after Stripe applied it' | 'Stripe returned an error';

/** A `fetch` that fails at the write with this index, and records what each write was. */
function faultyFetch(
  standIn: StripeStandIn,
  at: number,
  fault: Fault | undefined,
  kinds: string[] = [],
): StripeStandIn['fetch'] {
  let write = 0;
  let stopped = false;
  return async (input, init) => {
    // A stopped process sends nothing more, so the SDK's own retries reach nothing either.
    if (stopped) throw new TypeError('stopped');
    const request = new Request(input, init);
    if (request.method !== 'POST') return standIn.fetch(request);
    kinds.push(kindOf(new URL(request.url).pathname, await request.clone().text()));
    if (write++ !== at || fault === undefined) return standIn.fetch(request);
    if (fault === 'Stripe returned an error') {
      return Response.json(
        { error: { type: 'api_error', message: 'Stripe is unwell' } },
        { status: 500, headers: { 'stripe-should-retry': 'false' } },
      );
    }
    stopped = true;
    if (fault === 'stopped after Stripe applied it') await standIn.fetch(request);
    throw new TypeError('the reply never arrived');
  };
}

/** Dashboard-set default prices: a push moves one off `pro`, and retires `theme` under its own. */
async function setDefaultPrices(stripe: Stripe): Promise<void> {
  for await (const price of stripe.prices.list({ limit: 100 })) {
    if (price.recurring?.interval === 'year' || price.recurring === null) {
      await stripe.products.update(price.product as string, { default_price: price.id });
    }
  }
}

/** `before` with other products. */
const withProducts = (products: Catalog['products']) =>
  defineCatalog({ ...(before as Catalog), products });

const retirement = withProducts({
  pro: before.products.pro,
  theme: { ...before.products.theme, retired: true },
});

const withoutYearly = withProducts({
  pro: { ...before.products.pro, prices: { monthly: monthly(1200) } },
  theme: before.products.theme,
});

interface Scenario {
  name: string;
  prepare: (stripe: Stripe) => Promise<void>;
  catalog: Catalog;
  kinds: string[];
}

const scenarios: Scenario[] = [
  {
    name: 'the first push',
    prepare: async () => {},
    catalog: before,
    kinds: ['create portal configuration', 'create price', 'create product'],
  },
  {
    name: 'a changed catalog',
    prepare: async (stripe) => {
      await push(stripe, before);
      await setDefaultPrices(stripe);
    },
    catalog: after,
    kinds: [
      'archive price',
      'archive product',
      'create price',
      'create price with lookup key transfer',
      'create product',
      'set default price',
      'update portal configuration',
      'update product',
    ],
  },
  {
    name: "archiving a retired product's prices",
    prepare: async (stripe) => {
      await push(stripe, before);
      await setDefaultPrices(stripe);
    },
    catalog: retirement,
    kinds: ['archive price', 'archive product'],
  },
  {
    name: 'selling a retired product again',
    prepare: async (stripe) => {
      await push(stripe, before);
      await setDefaultPrices(stripe);
      await push(stripe, retirement);
    },
    catalog: before,
    kinds: ['create price with lookup key transfer', 'set default price', 'update product'],
  },
  {
    name: 'restoring a dropped price',
    prepare: async (stripe) => {
      await push(stripe, before);
      await push(stripe, withoutYearly);
    },
    catalog: before,
    kinds: ['create price with lookup key transfer', 'update portal configuration'],
  },
];

const faults: Fault[] = [
  'stopped before',
  'stopped after Stripe applied it',
  'Stripe returned an error',
];

describe.each(scenarios)('$name', ({ prepare, catalog, kinds }) => {
  let expected: Awaited<ReturnType<typeof readState>>;
  const seen: string[] = [];

  beforeAll(async () => {
    const standIn = createStripeStandIn();
    const stripe = clientFor(standIn.fetch);
    await prepare(stripe);
    await push(clientFor(faultyFetch(standIn, -1, undefined, seen)), catalog);
    expected = await readState(stripe);
  });

  test('makes every kind of write the table below stops at', () => {
    expect([...new Set(seen)].toSorted()).toEqual(kinds);
  });

  test('changes nothing the second time', async () => {
    const standIn = createStripeStandIn();
    const stripe = clientFor(standIn.fetch);
    await prepare(stripe);
    await push(stripe, catalog);
    const written = writes(standIn).length;
    expect(await push(stripe, catalog)).toEqual([]);
    expect(writes(standIn)).toHaveLength(written);
  });

  test.each(faults)('finishes on the next run when each write in turn is %s', async (fault) => {
    expect(seen.length).toBeGreaterThan(0);
    for (const [index, kind] of seen.entries()) {
      const standIn = createStripeStandIn();
      const stripe = clientFor(standIn.fetch);
      await prepare(stripe);
      // No retry: a stopped process makes none, and the SDK would only wait between them.
      const run = push(clientFor(faultyFetch(standIn, index, fault), SECRET_KEY, 0), catalog);
      const failed = await run.then(
        () => false,
        () => true,
      );
      expect([index, kind, failed]).toEqual([index, kind, true]);
      // A day later: Stripe has forgotten the idempotency keys of the stopped run.
      standIn.forgetIdempotencyKeys();
      await push(stripe, catalog);
      expect([index, kind, await readState(stripe)]).toEqual([index, kind, expected]);
      expect([index, kind, await push(stripe, catalog)]).toEqual([index, kind, []]);
    }
  });
});

describe('a changed catalog', () => {
  async function changed() {
    const standIn = createStripeStandIn();
    const stripe = clientFor(standIn.fetch);
    await push(stripe, before);
    const first = await stripe.prices.list({ lookup_keys: ['demo.pro.monthly'] });
    const plan = await planPush(stripe, after);
    await push(stripe, after);
    return { standIn, stripe, old: first.data[0]!, plan };
  }

  test('moves the lookup key to a new price and archives the old one', async () => {
    const { standIn, stripe, old } = await changed();
    const current = await stripe.prices.list({ lookup_keys: ['demo.pro.monthly'] });
    expect(current.data[0]).toMatchObject({ unit_amount: 1500, active: true });
    expect(current.data[0]!.id).not.toBe(old.id);
    expect(await stripe.prices.retrieve(old.id)).toMatchObject({
      active: false,
      lookup_key: null,
    });
    expect(standIn.requests.some(({ path }) => path.includes('subscriptions'))).toBe(false);
  });

  test('updates the renamed product, retires, and shows the dropped price', async () => {
    const { stripe, plan } = await changed();
    const state = await readState(stripe);
    expect(state.products.filter(({ metadata }) => metadata['product'] === 'pro')).toEqual([
      expect.objectContaining({ name: 'Professional', taxCode: 'txcd_10103000', active: true }),
    ]);
    expect(state.products.find(({ metadata }) => metadata['product'] === 'theme')!.active).toBe(
      false,
    );
    expect(state.prices.filter(({ product }) => product === 'theme')).toEqual([
      expect.objectContaining({ active: false }),
    ]);
    expect(plan.changes).toContainEqual(
      expect.objectContaining({ kind: 'archive-price', label: 'demo.pro.yearly' }),
    );
    expect(plan.changes).toContainEqual(
      expect.objectContaining({ kind: 'update-product', differences: ['name', 'tax code'] }),
    );
  });

  test('moves a default price, and archives every price of a retired product', async () => {
    const standIn = createStripeStandIn();
    const stripe = clientFor(standIn.fetch);
    await push(stripe, before);
    await setDefaultPrices(stripe);
    await push(stripe, after);
    const state = await readState(stripe);
    const named = (name: string) =>
      state.products.find(({ metadata }) => metadata['product'] === name)!;
    expect(named('pro').defaultPrice).toBe('pro 1500 month');
    // Stripe lets an archived product's default price be archived. Whether it then keeps it as the
    // default is not known; the stand-in keeps it.
    expect([named('theme').active, named('theme').defaultPrice]).toEqual([
      false,
      'theme 2500 once',
    ]);
    expect(state.prices.filter(({ product, active }) => product === 'theme' && active)).toEqual([]);
    expect(await push(stripe, after)).toEqual([]);
  });

  test('sells a retired product again with a new price', async () => {
    const { stripe } = await changed();
    const products = after.products as Catalog['products'];
    await push(stripe, withProducts({ ...products, theme: before.products.theme }));
    const state = await readState(stripe);
    expect(state.products.find(({ metadata }) => metadata['product'] === 'theme')!.active).toBe(
      true,
    );
    expect(
      state.prices.filter(({ product, active }) => product === 'theme' && active),
    ).toHaveLength(1);
  });
});

test('leaves a lookup key another application takes after the plan', async () => {
  const standIn = createStripeStandIn();
  const stripe = clientFor(standIn.fetch);
  let foreign: string | undefined;
  const racing: StripeStandIn['fetch'] = async (input, init) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    if (foreign === undefined && request.method === 'POST' && pathname === '/v1/prices') {
      const product = await stripe.products.create({ name: 'Theirs' });
      const price = await stripe.prices.create({
        product: product.id,
        currency: 'usd',
        unit_amount: 1,
        lookup_key: 'demo.pro.monthly',
      });
      foreign = price.id;
    }
    return standIn.fetch(request);
  };
  const failed = await push(clientFor(racing), before).then(
    () => false,
    () => true,
  );
  const holder = await stripe.prices.list({ lookup_keys: ['demo.pro.monthly'] });
  expect([failed, holder.data[0]?.id]).toEqual([true, foreign]);
});

async function refusal(stripe: Stripe, standIn: StripeStandIn, catalog: Catalog): Promise<string> {
  const written = writes(standIn).length;
  const error = await push(stripe, catalog).then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(PushRefusedError);
  expect(writes(standIn)).toHaveLength(written);
  return (error as Error).message;
}

describe('refuses before any write', () => {
  async function pushed() {
    const standIn = createStripeStandIn();
    const stripe = clientFor(standIn.fetch);
    await push(stripe, before);
    return { standIn, stripe };
  }

  test('a product the catalog no longer has, even one already archived', async () => {
    const { standIn, stripe } = await pushed();
    const dropped = withProducts({ pro: before.products.pro });
    expect(await refusal(stripe, standIn, dropped)).toContain('"theme"');
    await push(stripe, after);
    expect(await refusal(stripe, standIn, dropped)).toContain('"theme"');
  });

  test.each([
    ['a repeating price', 'theme', { monthly: monthly(100) }],
    ['a once price', 'pro', { lifetime: once(100) }],
  ])('a product changed to %s', async (_kind, name, prices) => {
    const { standIn, stripe } = await pushed();
    const products = before.products as Catalog['products'];
    const switched = withProducts({ ...products, [name]: { ...products[name]!, prices } });
    expect(await refusal(stripe, standIn, switched)).toContain(`"${name}" cannot change`);
  });

  test('more subscription products than the portal offers', async () => {
    const standIn = createStripeStandIn();
    const stripe = clientFor(standIn.fetch);
    const many = (count: number) =>
      withProducts(
        Object.fromEntries(
          Array.from({ length: count }, (_, index) => [`plan-${index}`, before.products.pro]),
        ),
      );
    expect(await refusal(stripe, standIn, many(11))).toContain('at most 10');
    await push(stripe, many(10));
  });

  test('two prices of one interval, which the portal cannot offer', async () => {
    const standIn = createStripeStandIn();
    const stripe = clientFor(standIn.fetch);
    const doubled = withProducts({
      pro: { ...before.products.pro, prices: { monthly: monthly(1), founder: monthly(2) } },
    });
    expect(await refusal(stripe, standIn, doubled)).toContain('two monthly prices');
  });

  test("a lookup key held by another application's price", async () => {
    const standIn = createStripeStandIn();
    const stripe = clientFor(standIn.fetch);
    const product = await stripe.products.create({ name: 'Theirs' });
    await stripe.prices.create({
      product: product.id,
      currency: 'usd',
      unit_amount: 1,
      lookup_key: 'demo.pro.monthly',
    });
    expect(await refusal(stripe, standIn, before)).toContain('demo.pro.monthly');
  });

  test('two products for one name, and two active portal configurations', async () => {
    const { standIn, stripe } = await pushed();
    await stripe.products.create({ name: 'Again', metadata: pro() });
    await stripe.billingPortal.configurations.create({
      features: { invoice_history: { enabled: true } },
      metadata: { application: 'demo' },
    });
    const message = await refusal(stripe, standIn, before);
    expect(message).toContain('two products for "pro"');
    expect(message).toContain('2 active portal configurations');
  });
});

const pro = () => ({ application: 'demo', product: 'pro' });

test('a lost reply that the SDK retries itself makes nothing twice', async () => {
  const standIn = createStripeStandIn();
  const keys: (string | null)[] = [];
  // One lost reply is enough: the SDK waits before each retry it makes.
  const client = clientFor(async (input, init) => {
    const request = new Request(input, init);
    const response = await standIn.fetch(request.clone());
    if (new URL(request.url).pathname !== '/v1/prices' || request.method !== 'POST') {
      return response;
    }
    keys.push(request.headers.get('idempotency-key'));
    return keys.length === 1
      ? Response.json({ error: { type: 'api_error' } }, { status: 500 })
      : response;
  });
  await push(client, before);
  // The retry carried the first attempt's key, so Stripe replayed what it had already made.
  expect(keys.slice(0, 2)).toEqual([keys[0]!, keys[0]!]);
  const clean = createStripeStandIn();
  await push(clientFor(clean.fetch), before);
  expect(await readState(clientFor(standIn.fetch))).toEqual(
    await readState(clientFor(clean.fetch)),
  );
});

test('never changes objects of another application, or of none, past the first page', async () => {
  const standIn = createStripeStandIn();
  const stripe = clientFor(standIn.fetch);
  const foreign: string[] = [];
  for (let index = 0; index < 105; index += 1) {
    const metadata = index % 2 === 0 ? { application: 'other', product: 'pro' } : undefined;
    const product = await stripe.products.create({ name: `Theirs ${index}`, metadata: metadata! });
    foreign.push(product.id);
  }
  await stripe.billingPortal.configurations.create({
    features: { invoice_history: { enabled: true } },
    metadata: { application: 'other' },
  });
  await push(stripe, before);
  const listed = await stripe.products.list({ limit: 100 });
  const owned = listed.data.find(
    ({ metadata }) => metadata['application'] === 'demo' && metadata['product'] === 'pro',
  )!;
  const unowned = await stripe.prices.create({
    product: owned.id,
    currency: 'usd',
    unit_amount: 7,
  });
  await push(stripe, after);
  expect(await stripe.prices.retrieve(unowned.id)).toMatchObject({ active: true });
  for (const id of foreign) {
    expect(await stripe.products.retrieve(id)).toMatchObject({ active: true });
  }
  const portals = await stripe.billingPortal.configurations.list({ limit: 100 });
  expect(portals.data).toHaveLength(2);
});

test('keeps one portal configuration, which a new account makes its default', async () => {
  const standIn = createStripeStandIn();
  const stripe = clientFor(standIn.fetch);
  await push(stripe, before);
  const first = await readState(stripe);
  expect(first.portals).toEqual([
    {
      active: true,
      // Stripe makes an account's first configuration its default without being asked.
      isDefault: true,
      metadata: { application: 'demo' },
      cancel: 'at_period_end',
      cancelEnabled: true,
      paymentMethod: true,
      invoices: true,
      update: true,
      offered: [{ product: 'pro', prices: ['pro 1200 month', 'pro 12000 year'] }],
    },
  ]);
  await push(stripe, after);
  const second = await readState(stripe);
  expect(second.portals.map(({ offered }) => offered)).toEqual([
    [
      { product: 'basic', prices: ['basic 500 month'] },
      { product: 'pro', prices: ['pro 1500 month'] },
    ],
  ]);
  expect(await push(stripe, after)).toEqual([]);
});

test('leaves the default configuration an account already has', async () => {
  const standIn = createStripeStandIn();
  const stripe = clientFor(standIn.fetch);
  const theirs = await stripe.billingPortal.configurations.create({
    features: { invoice_history: { enabled: true } },
  });
  await push(stripe, before);
  await push(stripe, after);
  const { data } = await stripe.billingPortal.configurations.list({ is_default: true });
  expect(data).toEqual([theirs]);
});

test('offers no switching without subscription products, and reactivates its configuration', async () => {
  const standIn = createStripeStandIn();
  const stripe = clientFor(standIn.fetch);
  const onlyOnce = withProducts({
    theme: { ...before.products.theme, prices: { lifetime: once(2500), extra: once(100) } },
  });
  await push(stripe, onlyOnce);
  const configurations = await stripe.billingPortal.configurations.list();
  const [portal] = configurations.data;
  expect(portal!.features.subscription_update.enabled).toBe(false);
  await stripe.billingPortal.configurations.update(portal!.id, { active: false });
  expect(await push(stripe, onlyOnce)).toEqual(['update-portal']);
  expect(await push(stripe, onlyOnce)).toEqual([]);
});
