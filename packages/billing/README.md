# Billing

`@lostgradient/billing` lets an application describe what it sells in one TypeScript file, and makes a [Stripe](https://docs.stripe.com) account match it with `billing push`.

## Workspace usage

Add `"@lostgradient/billing": "workspace:*"` to the dependencies of the workspace that sells.

## The catalog

```typescript
import { defineCatalog, monthly, once, yearly } from '@lostgradient/billing/catalog';

export default defineCatalog({
  application: 'hemitone',
  currency: 'usd',
  features: ['export', 'themes'],
  products: {
    pro: {
      name: 'Pro',
      taxCode: 'txcd_10103001',
      features: ['export'],
      prices: { monthly: monthly(1200), yearly: yearly(12_000) },
    },
    themes: {
      name: 'Theme pack',
      taxCode: 'txcd_10302000',
      features: ['themes'],
      prices: { lifetime: once(2500) },
    },
  },
});
```

`@lostgradient/billing/catalog` imports nothing, so a pricing page in a browser can import the catalog file.

- Amounts are whole numbers in the currency's smallest unit: `1200` is US$12.00.
- Names of the application, products and prices are lower-case letters, digits and hyphens, starting with a letter. A price is named `<product>.<price>`, such as `pro.monthly`, and its Stripe lookup key is `<application>.<product>.<price>`.
- A product's prices either all repeat (`monthly`, `yearly`) or are all paid `once`, and it cannot change from one to the other.
- A subscription product has at most one price for each interval, and there can be at most 10 subscription products that are not retired, which is the most one Stripe customer portal configuration offers.
- To stop selling a product, mark it `retired: true` and keep it in the catalog, so that people who bought it keep its features. A push refuses a product that was removed.
- `seller` is `stripe` by default: Stripe is the seller of record and handles tax. `seller: 'self'` means the application handles its own tax registrations.

## Pushing

```sh
export STRIPE_SECRET_KEY=sk_test_...
bunx --bun billing push --catalog billing.ts
```

The command prints what it would create, change or archive, then asks. After you agree it reads the account again, and if the plan is no longer the one it showed, it changes nothing and exits 1. Without a terminal it changes nothing and exits 1 unless given `--yes`. With nothing to change it says so and exits 0. A live key needs `--live`, and `--live` with a test key is refused.

The catalog file is loaded as it is, so a TypeScript catalog needs Bun (the `--bun` above) or Node 22.18 or later. A JavaScript catalog needs Node 22.12 or later.

The key is read only from `STRIPE_SECRET_KEY` and is never printed. The command removes the variable from its environment before it loads the catalog file. That is not a sandbox: the catalog is your own code, run with your permissions and trusted, and a process it starts can still be given the environment the command was started with. A restricted key works with write access to Products, Prices and Customer portal.

A push:

- creates products and prices, and renames a product or changes its tax code in place;
- gives a new amount a new price, moves the lookup key to it and archives the old price. Existing subscriptions keep the price they have;
- archives a price the catalog dropped, and a retired product with all its prices. The product is archived first, because Stripe refuses to archive the default price of an active product;
- keeps one customer portal configuration for the application, which lets a subscriber cancel at the end of the period, update a payment method, see invoices and switch between subscription prices. A switch is invoiced when it is made. The command never asks for this configuration to be the account's default, but Stripe makes the first configuration an account creates through the API its default, and the command says so when the one it wrote is. Unless it is the default, pass its identifier when you open a portal session.

It reads and changes only objects whose `application` metadata is the catalog's, so applications can share one account. It never creates a webhook destination.

A push that is stopped partway finishes when it is run again. Do not run two at once: each could create the same product.

## Testing

`createStripeStandIn()` answers the Stripe SDK's own requests in memory, in Bun and in workerd. It covers products, prices, lookup keys, customer portal configurations, idempotency keys and Stripe's errors for them. It refuses any other path or parameter, and a value it can tell is wrong. It does not know Stripe's tax codes, so it accepts any string as one.

```typescript
import { createStripeStandIn } from '@lostgradient/billing/testing';
import { Stripe } from 'stripe';

const standIn = createStripeStandIn();
const stripe = new Stripe('sk_test_stand_in', {
  httpClient: Stripe.createFetchHttpClient(standIn.fetch as typeof fetch),
});
await stripe.products.create({ name: 'Pro' });
```

The stand-in can differ from Stripe. `bun run --filter '@lostgradient/billing' test:sandbox` runs a push against the test account named by `STRIPE_SECRET_KEY`, which then also needs write access to Customers, Payment methods and Subscriptions. It refuses a live key, archives what it made and runs in no CI job.
