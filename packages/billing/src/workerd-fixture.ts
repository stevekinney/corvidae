/** A Worker that pushes a catalog to the stand-in from inside the isolate and reports the result. */

import { Stripe } from 'stripe';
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
    return Response.json({
      first: first.changes.map((change) => change.kind),
      second: second.changes.length,
      amount: price.data[0]!.unit_amount,
      conflict,
    });
  },
};
