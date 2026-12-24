import { rejectionOf, throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { expect, test } from 'bun:test';
import { clientFor, SECRET_KEY } from './push.test-support.ts';
import { createStripeStandIn, type StripeStandIn } from './testing.ts';

test('replays a request under its idempotency key until Stripe forgets it', async () => {
  const standIn = createStripeStandIn();
  const stripe = clientFor(standIn.fetch);
  const options = { idempotencyKey: 'one' };
  const first = await stripe.products.create({ name: 'Pro' }, options);
  const replayed = await stripe.products.create({ name: 'Pro' }, options);
  expect(replayed.id).toBe(first.id);
  const conflict = stripe.products.create({ name: 'Basic' }, options);
  expect(await throwingRejectionOf(conflict)).toThrow('same parameters');
  standIn.forgetIdempotencyKeys();
  const forgotten = await stripe.products.create({ name: 'Pro' }, options);
  expect(forgotten.id).not.toBe(first.id);
});

test('answers 500 to the next POST, and saves that against its key as Stripe does', async () => {
  const standIn = createStripeStandIn();
  const stripe = clientFor(standIn.fetch);
  const failed = { statusCode: 500 };
  const names = async () => {
    const { data } = await stripe.products.list();
    return data.map(({ name }) => name).toSorted();
  };
  standIn.failNextPost();
  const key = { idempotencyKey: 'one' };
  expect(await rejectionOf(stripe.products.create({ name: 'Pro' }, key))).toMatchObject(failed);
  expect(await rejectionOf(stripe.products.create({ name: 'Pro' }, key))).toMatchObject(failed);
  expect(await names()).toEqual([]);
  await stripe.products.create({ name: 'Basic' });
  standIn.failNextPost({ afterTheWork: true });
  expect(await rejectionOf(stripe.products.create({ name: 'Team' }))).toMatchObject(failed);
  expect(await names()).toEqual(['Basic', 'Team']);
});

test("answers with Stripe's errors", async () => {
  const standIn = createStripeStandIn();
  const stripe = clientFor(standIn.fetch);
  const product = await stripe.products.create({ name: 'Pro' });
  const price = { product: product.id, currency: 'usd', unit_amount: 100, lookup_key: 'a.b.c' };
  const first = await stripe.prices.create(price);
  const taken = stripe.prices.create(price);
  expect(await throwingRejectionOf(taken)).toThrow('already uses that lookup key');
  const second = await stripe.prices.create({ ...price, transfer_lookup_key: true });
  const transferred = await stripe.prices.retrieve(first.id);
  expect(transferred.lookup_key).toBeNull();
  await stripe.products.update(product.id, { default_price: second.id });
  const archive = stripe.prices.update(second.id, { active: false });
  expect(await throwingRejectionOf(archive)).toThrow('default price');
  expect(await rejectionOf(stripe.products.retrieve('prod_none'))).toMatchObject({
    code: 'resource_missing',
    statusCode: 404,
  });
  const unknown = stripe.products.create({ name: 'Pro', description: 'x' });
  expect(await throwingRejectionOf(unknown)).toThrow('unknown parameter: description');
  const uncovered = Promise.resolve(stripe.coupons.list());
  expect(await throwingRejectionOf(uncovered)).toThrow('Unrecognized request URL');
});

/** A request as written, for the parameters the SDK's types do not allow. */
async function send(standIn: StripeStandIn, method: 'GET' | 'POST', path: string, query: string) {
  const post = method === 'POST';
  const response = await standIn.fetch(`https://api.stripe.com${path}${post ? '' : `?${query}`}`, {
    method,
    headers: { authorization: `Bearer ${SECRET_KEY}` },
    ...(post ? { body: query } : {}),
  });
  const body = (await response.json()) as { error?: { message: string } };
  return { status: response.status, message: body.error?.message ?? '' };
}

test('refuses every parameter it does not model, at any depth', async () => {
  const standIn = createStripeStandIn();
  const stripe = clientFor(standIn.fetch);
  const product = await stripe.products.create({ name: 'Pro' });
  const price = `product=${product.id}&currency=usd&unit_amount=1`;
  const portal = 'features[subscription_cancel][enabled]=true';
  const cases: ['GET' | 'POST', string, string, string][] = [
    [
      'POST',
      '/v1/prices',
      `${price}&recurring[interval]=month&recurring[interval_count]=2`,
      'count',
    ],
    [
      'POST',
      '/v1/prices',
      `${price}&recurring[interval]=month&recurring[usage_type]=x`,
      'usage_type',
    ],
    ['POST', '/v1/prices', `${price}&recurring[interval]=fortnight`, 'interval'],
    ['POST', '/v1/prices', `product=${product.id}&currency=dollars&unit_amount=1`, 'currency'],
    [
      'POST',
      '/v1/billing_portal/configurations',
      `${portal}&features[subscription_cancel][mode]=x`,
      'mode',
    ],
    [
      'POST',
      '/v1/billing_portal/configurations',
      `${portal}&features[subscription_cancel][reason]=x`,
      'reason',
    ],
    [
      'POST',
      '/v1/billing_portal/configurations',
      `features[customer_update][enabled]=true`,
      'customer_update',
    ],
    ['POST', '/v1/billing_portal/configurations', 'features=all', 'features'],
    ['POST', '/v1/products', 'name=Pro&name=Basic', 'name'],
    ['POST', '/v1/products', 'name=Pro&active=yes', 'active'],
    ['GET', '/v1/products', 'limit=101', 'limit'],
    ['GET', '/v1/prices', 'currency=usd', 'currency'],
    ['GET', `/v1/products/${product.id}`, 'expand[0]=default_price', 'expand'],
  ];
  for (const [method, path, query, named] of cases) {
    const { status, message } = await send(standIn, method, path, query);
    expect([query, status, message.includes(named)]).toEqual([query, 400, true]);
  }
  const products = await stripe.products.list();
  const prices = await stripe.prices.list();
  const portals = await stripe.billingPortal.configurations.list();
  expect([products.data.length, prices.data.length, portals.data.length]).toEqual([1, 0, 0]);
});

test('refuses an unknown cursor, a long lookup key and a new feature without `enabled`', async () => {
  const standIn = createStripeStandIn();
  const stripe = clientFor(standIn.fetch);
  const { id } = await stripe.products.create({ name: 'Pro' });
  const price = `product=${id}&currency=usd&unit_amount=1`;
  const cases: ['GET' | 'POST', string, string, string][] = [
    ['GET', '/v1/products', 'starting_after=prod_none', 'prod_none'],
    ['GET', '/v1/prices', 'starting_after=price_none', 'price_none'],
    ['GET', '/v1/billing_portal/configurations', 'starting_after=bpc_none', 'bpc_none'],
    ['POST', '/v1/prices', `${price}&lookup_key=${'k'.repeat(201)}`, 'lookup_key'],
    ['GET', '/v1/prices', `lookup_keys[0]=${'k'.repeat(201)}`, 'lookup_keys'],
    [
      'POST',
      '/v1/billing_portal/configurations',
      'features[subscription_cancel][mode]=immediately',
      'features[subscription_cancel][enabled]',
    ],
  ];
  for (const [method, path, query, named] of cases) {
    const { status, message } = await send(standIn, method, path, query);
    expect([query, status >= 400, message.includes(named)]).toEqual([query, true, true]);
  }
  const longest = await send(
    standIn,
    'POST',
    '/v1/prices',
    `${price}&lookup_key=${'k'.repeat(200)}`,
  );
  expect(longest.status).toBe(200);
});

test('leaves a feature enabled when an update does not say', async () => {
  const stripe = clientFor(createStripeStandIn().fetch);
  const { id } = await stripe.billingPortal.configurations.create({
    features: { subscription_cancel: { enabled: true } },
  });
  const updated = await stripe.billingPortal.configurations.update(id, {
    features: { subscription_cancel: { mode: 'immediately' } },
  });
  expect(updated.features.subscription_cancel).toMatchObject({
    enabled: true,
    mode: 'immediately',
  });
});

test('pages on from an object the filter no longer matches', async () => {
  const stripe = clientFor(createStripeStandIn().fetch);
  const older = await stripe.products.create({ name: 'Older' });
  const newer = await stripe.products.create({ name: 'Newer' });
  await stripe.products.update(newer.id, { active: false });
  const { data } = await stripe.products.list({ active: true, starting_after: newer.id });
  expect(data.map((product) => product.id)).toEqual([older.id]);
});

test('unsets a metadata key given an empty value, as Stripe does', async () => {
  const stripe = clientFor(createStripeStandIn().fetch);
  const metadata = { '0': 'zero', application: 'demo' };
  const { id } = await stripe.products.create({ name: 'Pro', metadata });
  const without = await stripe.products.update(id, { metadata: { application: '' } });
  expect(without.metadata).toEqual({ '0': 'zero' });
  const empty = await stripe.products.update(id, { metadata: '' });
  expect(empty.metadata).toEqual({});
});

test("marks an account's first portal configuration as its default, and no later one", async () => {
  const stripe = clientFor(createStripeStandIn().fetch);
  const features = { invoice_history: { enabled: true } };
  const first = await stripe.billingPortal.configurations.create({ features });
  const second = await stripe.billingPortal.configurations.create({ features });
  expect([first.is_default, second.is_default]).toEqual([true, false]);
});

test('archives a default price only once its product is archived', async () => {
  const stripe = clientFor(createStripeStandIn().fetch);
  const { id } = await stripe.products.create({ name: 'Pro' });
  const price = await stripe.prices.create({ product: id, currency: 'usd', unit_amount: 1 });
  await stripe.products.update(id, { default_price: price.id });
  await stripe.products.update(id, { active: false });
  const archived = await stripe.prices.update(price.id, { active: false });
  expect(archived.active).toBe(false);
});

test("lists only active prices unless asked, and a portal's products only when expanded", async () => {
  const stripe = clientFor(createStripeStandIn().fetch);
  const product = await stripe.products.create({ name: 'Pro' });
  const price = await stripe.prices.create({
    product: product.id,
    currency: 'usd',
    unit_amount: 100,
    recurring: { interval: 'month' },
  });
  const portal = await stripe.billingPortal.configurations.create({
    features: {
      subscription_update: {
        enabled: true,
        default_allowed_updates: ['price'],
        products: [{ product: product.id, prices: [price.id] }],
      },
    },
  });
  expect(portal.features.subscription_update.products).toBeUndefined();
  const expanded = await stripe.billingPortal.configurations.retrieve(portal.id, {
    expand: ['features.subscription_update.products'],
  });
  expect(expanded.features.subscription_update.products).toHaveLength(1);
  await stripe.prices.update(price.id, { active: false });
  const active = await stripe.prices.list();
  const archived = await stripe.prices.list({ active: false });
  expect([active.data.length, archived.data.length]).toEqual([0, 1]);
});
