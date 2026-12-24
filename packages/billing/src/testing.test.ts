import { rejectionOf, throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { expect, test } from 'bun:test';
import { clientFor } from './push.test-support.ts';
import { createStripeStandIn } from './testing.ts';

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
  const uncovered = Promise.resolve(stripe.customers.list());
  expect(await throwingRejectionOf(uncovered)).toThrow('Unrecognized request URL');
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
