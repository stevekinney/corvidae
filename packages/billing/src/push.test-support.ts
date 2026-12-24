/** What the push and command tests share: a stand-in account, catalogs and a reading of its state. */

import { Stripe } from 'stripe';
import { defineCatalog, monthly, once, yearly, type Catalog } from './catalog.ts';
import { applyPush, planPush } from './push.ts';
import { createStripeStandIn, type StripeStandIn } from './testing.ts';

export const SECRET_KEY = 'sk_test_51PushTestKeyThatMustNeverBePrinted';

type Fetch = StripeStandIn['fetch'];

export function clientFor(fetch: Fetch, key = SECRET_KEY, maxNetworkRetries = 2): Stripe {
  return new Stripe(key, {
    maxNetworkRetries,
    telemetry: false,
    httpClient: Stripe.createFetchHttpClient(fetch as typeof globalThis.fetch),
  });
}

export async function push(stripe: Stripe, catalog: Catalog): Promise<string[]> {
  const plan = await planPush(stripe, catalog);
  await applyPush(stripe, plan);
  return plan.changes.map((change) => change.kind);
}

const features = ['export', 'sharing', 'themes'] as const;

/** The first catalog of the change scenario. */
export const before = defineCatalog({
  application: 'demo',
  currency: 'usd',
  features,
  products: {
    pro: {
      name: 'Pro',
      taxCode: 'txcd_10103001',
      features: ['export', 'sharing'],
      prices: { monthly: monthly(1200), yearly: yearly(12_000) },
    },
    theme: {
      name: 'Theme pack',
      taxCode: 'txcd_10302000',
      features: ['themes'],
      prices: { lifetime: once(2500) },
    },
  },
});

/** `before` with a new amount, a rename, a dropped price, a retirement and a new product. */
export const after = defineCatalog({
  application: 'demo',
  currency: 'usd',
  features,
  products: {
    pro: {
      name: 'Professional',
      taxCode: 'txcd_10103000',
      features: ['export', 'sharing'],
      prices: { monthly: monthly(1500) },
    },
    theme: {
      name: 'Theme pack',
      taxCode: 'txcd_10302000',
      features: ['themes'],
      prices: { lifetime: once(2500) },
      retired: true,
    },
    basic: {
      name: 'Basic',
      taxCode: 'txcd_10103001',
      features: ['export'],
      prices: { monthly: monthly(500) },
    },
  },
});

/**
 * Everything in the account, with identifiers replaced by what they stand for, so two accounts
 * that hold the same things read the same. A duplicate shows as a second entry.
 */
export async function readState(stripe: Stripe) {
  const products: Stripe.Product[] = [];
  const prices: Stripe.Price[] = [];
  const portals: Stripe.BillingPortal.Configuration[] = [];
  for (const active of [true, false]) {
    for await (const product of stripe.products.list({ active, limit: 100 })) {
      products.push(product);
    }
    for await (const price of stripe.prices.list({ active, limit: 100 })) prices.push(price);
    for await (const portal of stripe.billingPortal.configurations.list({
      active,
      limit: 100,
      expand: ['data.features.subscription_update.products'],
    })) {
      portals.push(portal);
    }
  }
  const productName = (id: string) =>
    products.find((product) => product.id === id)?.metadata['product'] ?? id;
  const priceName = (id: string) => {
    const price = prices.find((candidate) => candidate.id === id)!;
    return `${productName(price.product as string)} ${price.unit_amount} ${price.recurring?.interval ?? 'once'}`;
  };
  const byText = (a: unknown, b: unknown) => JSON.stringify(a).localeCompare(JSON.stringify(b));
  return {
    products: products
      .map((product) => ({
        name: product.name,
        active: product.active,
        taxCode: product.tax_code,
        metadata: product.metadata,
        defaultPrice: product.default_price ? priceName(product.default_price as string) : null,
      }))
      .toSorted(byText),
    prices: prices
      .map((price) => ({
        product: productName(price.product as string),
        amount: price.unit_amount,
        currency: price.currency,
        interval: price.recurring?.interval ?? 'once',
        active: price.active,
        lookupKey: price.lookup_key,
        metadata: price.metadata,
      }))
      .toSorted(byText),
    portals: portals.map((portal) => {
      const update = portal.features.subscription_update;
      return {
        active: portal.active,
        isDefault: portal.is_default,
        metadata: portal.metadata,
        cancel: portal.features.subscription_cancel.mode,
        cancelEnabled: portal.features.subscription_cancel.enabled,
        paymentMethod: portal.features.payment_method_update.enabled,
        invoices: portal.features.invoice_history.enabled,
        update: update.enabled,
        offered: (update.products ?? [])
          .map((entry) => ({
            product: productName(entry.product),
            prices: entry.prices.map(priceName).toSorted(),
          }))
          .toSorted(byText),
      };
    }),
  };
}

export { createStripeStandIn };
