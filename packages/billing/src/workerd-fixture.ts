/** A Worker that pushes a catalog to the stand-in from inside the isolate and reports the result. */

import { MemoryStorage } from '@lostgradient/storage';
import { Stripe } from 'stripe';
import { createBilling } from './billing.ts';
import { defineCatalog, monthly } from './catalog.ts';
import { applyPush, planPush } from './push.ts';
import { createStripeStandIn } from './testing.ts';

const catalog = defineCatalog({
  application: 'worker',
  currency: 'usd',
  features: ['export'],
  products: {
    pro: {
      name: 'Pro',
      taxCode: 'txcd_10103001',
      features: ['export'],
      prices: { monthly: monthly(1200) },
    },
  },
});

/** The statuses of a signed event, and of the same one with a changed body. */
async function deliverEvents(): Promise<number[]> {
  const secret = 'whsec_worker_for_tests';
  const billing = createBilling({
    catalog,
    storage: new MemoryStorage(),
    origin: 'https://billing.test',
    account: () => null,
    stripe: { secretKey: 'sk_test_worker', webhookSecret: secret },
  });
  const payload = JSON.stringify({ object: 'v2.core.event', type: 'v1.unknown' });
  const signature = await new Stripe('sk_test_worker').webhooks.generateTestHeaderStringAsync({
    payload,
    secret,
    cryptoProvider: Stripe.createSubtleCryptoProvider(),
  });
  const statusOf = async (body: string) => {
    const headers = { 'stripe-signature': signature };
    const url = 'https://billing.test/billing/webhook';
    const { status } = await billing.fetch(new Request(url, { method: 'POST', headers, body }));
    return status;
  };
  return [await statusOf(payload), await statusOf(`${payload} `)];
}

export default {
  async fetch(): Promise<Response> {
    const stripe = new Stripe('sk_test_worker', {
      httpClient: Stripe.createFetchHttpClient(createStripeStandIn().fetch as typeof fetch),
    });
    const first = await planPush(stripe, catalog);
    await applyPush(stripe, first);
    const second = await planPush(stripe, catalog);
    const price = await stripe.prices.list({ lookup_keys: ['worker.pro.monthly'] });
    const conflict = await stripe.prices
      .create({
        product: price.data[0]!.product as string,
        currency: 'usd',
        unit_amount: 1,
        lookup_key: 'worker.pro.monthly',
      })
      .then(
        () => 'accepted',
        (error: unknown) => (error instanceof Stripe.errors.StripeError ? error.type : 'other'),
      );
    const webhook = await deliverEvents();
    return Response.json({
      webhook,
      first: first.changes.map((change) => change.kind),
      second: second.changes.length,
      amount: price.data[0]!.unit_amount,
      conflict,
    });
  },
};
