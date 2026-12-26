# Billing

`@lostgradient/billing` lets an application describe what it sells in one TypeScript file, makes a [Stripe](https://docs.stripe.com) account match it with `billing push`, and answers what each account has paid for.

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

The command shows which Stripe account the key is for, by its id and name, or says that the account couldn't be read with this key. It then prints what it would create, change or archive, and asks. After you agree it reads the account again, and if the plan is no longer the one it showed, it changes nothing and exits 1. Without a terminal it changes nothing and exits 1 unless given `--yes`. With nothing to change it says so and exits 0. A live key needs `--live`, and `--live` with a test key is refused.

The catalog file is loaded as it is, so a TypeScript catalog needs Bun (the `--bun` above) or Node 22.18 or later. A JavaScript catalog needs Node 22.12 or later.

The key is read only from `STRIPE_SECRET_KEY` and is never printed. The command removes the variable from its environment before it loads the catalog file. That is not a sandbox: the catalog is your own code, run with your permissions and trusted, and a process it starts can still be given the environment the command was started with. A restricted key works with write access to Products, Prices and Customer portal.

A push:

- creates products and prices, and renames a product or changes its tax code in place;
- gives a new amount a new price, moves the lookup key to it and archives the old price. Existing subscriptions keep the price they have;
- archives a price the catalog dropped, and a retired product with all its prices. The product is archived first, because Stripe refuses to archive the default price of an active product;
- keeps one customer portal configuration for the application, which lets a subscriber cancel at the end of the period, update a payment method, see invoices and switch between subscription prices. A switch is invoiced when it is made. The command never asks for this configuration to be the account's default, but Stripe makes the first configuration an account creates through the API its default, and the command says so when the one it wrote is. Unless it is the default, pass its identifier when you open a portal session.

It reads and changes only objects whose `application` metadata is the catalog's, so applications can share one account. It never creates a webhook destination.

A push that is stopped partway finishes when it is run again. Do not run two at once: each could create the same product.

## What an account has paid for

```typescript
import { createBilling } from '@lostgradient/billing';
import { defineCatalog, once } from '@lostgradient/billing/catalog';
import { MemoryStorage } from '@lostgradient/storage';

// Your own sign-in: who a request is from, or `null` for a visitor who isn't signed in.
declare function readSession(request: Request): Promise<{ accountId: string } | null>;

// Usually the default export of the catalog file that `billing push` reads.
const catalog = defineCatalog({
  application: 'hemitone',
  currency: 'usd',
  features: ['themes'],
  products: {
    themes: {
      name: 'Theme pack',
      taxCode: 'txcd_10302000',
      features: ['themes'],
      prices: { lifetime: once(2500) },
    },
  },
});

const billing = createBilling({
  catalog,
  storage: new MemoryStorage(),
  stripe: {
    secretKey: process.env['STRIPE_SECRET_KEY']!,
    webhookSecret: process.env['STRIPE_WEBHOOK_SECRET']!,
  },
  origin: 'https://hemitone.example',
  account: async (request) => {
    const session = await readSession(request);
    return session === null ? null : { id: session.accountId, canManage: true };
  },
  onError: (error) => console.error(error.code, error.accountId, error.message),
});

await billing.refresh('account-1'); // Reads Stripe and saves what it says.
await billing.has('account-1', 'themes'); // Reads storage only.
await billing.summary('account-1'); // Reads storage only.
```

Use a store that lasts, such as SQLite, D1 or Postgres: `MemoryStorage` forgets on restart. It must support `conditionalBatch`, and the key must be a secret or restricted one, test or live. Test and live mode, and each application, keep their own records in one store. The service's restricted key needs write access to Customers, Checkout Sessions, Customer portal and Subscriptions, which closing an account cancels, and read access to Charges, PaymentIntents, Disputes, Invoices and Prices.

An account id is stored and sent to Stripe as metadata, and stays after the account closes, so use ids that say nothing about the person, never an email address or a name.

`refresh`, and `refreshStale` through it, are the only calls that write what Stripe says. `has` and `summary` answer from what it last saved, and work out features from the catalog each time they are asked, so a feature added to a product reaches earlier buyers at once. When Stripe cannot be reached, `refresh` rejects and the last answer stands.

A summary holds:

- `plan`: the newest subscription that has not ended, or else the newest, or `null`. `price` is the full price. An `active` plan also has `nextAmount`, before tax, when a discount makes the next bill differ from it. `status` is `active` (with `renewsAt`), `ending` (with `endsAt`), `payment-problem`, `processing` or `ended`.
- `purchases`: one-time purchases, newest first. `status` is `owned`, `processing`, `disputed` while a dispute is open, or `refunded` after a full refund or a lost dispute. A purchase whose payment failed is left out.
- `grants`: features given without a purchase, that have not expired.
- `features`: what the account has now.
- `checkedAt`: when Stripe was last read, or `null`.

A subscription gives nothing until its first invoice is paid, because Stripe calls it `active` before a slow bank payment arrives. It keeps giving its features while Stripe retries a failed renewal, and stops when Stripe marks it `canceled` or `unpaid`. A subscription set to end stops at that time, with or without a `refresh`.

A refund or a dispute of a subscription payment does not end the plan, because a refund can be a courtesy. When it should end, cancel the subscription in Stripe as well. So that a disputed payment ends it without you, choose in the Dashboard, under [Manage disputed payments](https://dashboard.stripe.com/settings/billing/automatic), to cancel the subscription, as [Stripe's guide](https://docs.stripe.com/billing/subscriptions/cancel#configure-automatic-cancellation-after-a-dispute) describes. Stripe does this only for card payments disputed in full, and not on test clocks.

### Free access

`grant(accountId, { feature, reason, expiresAt? })` gives an account a feature without a purchase, and returns the grant with its `id`. `expiresAt` is an ISO 8601 date and time with its time zone, such as `2027-02-01T00:00:00Z`, and has to be in the future. `removeGrant(accountId, id)` takes it away and says whether there was one. Both work for an account that never bought anything, and nothing Stripe says removes a grant.

### Missed updates

`refreshStale({ limit, before? })` refreshes the accounts tried longest ago, at most `limit` of them, so that a webhook that never arrived is put right. Billing starts no timer: call it from your own schedule. It tries only accounts last tried before `before`, a time in milliseconds from the same clock as `now`, which is the time the call began unless you give an earlier one. A later one is refused. It returns `{ refreshed, failed, more }`, where `more` says such an account remains. An account that fails is reported as `refresh-failed` and moved to the back. Only accounts with a Stripe customer are in the queue. If the store fails to move an account's place in the queue, as when it is full or read-only, the call tries its other accounts and then rejects with `refresh-failed`, so that a loop stops.

A scheduled call can leave alone the accounts read in the last day. To go through every account, set `before` once ahead of the loop, so that no account is tried twice and the loop ends:

```typescript
import type { Billing } from '@lostgradient/billing';

declare const billing: Billing;

// Up to 100 of the accounts not read in the last day.
const DAY = 24 * 60 * 60 * 1000;
await billing.refreshStale({ limit: 100, before: Date.now() - DAY });

// Every account, 100 at a time.
const before = Date.now();
let more: boolean;
do {
  ({ more } = await billing.refreshStale({ limit: 100, before }));
} while (more);
```

### After a purchase

```typescript
import { createBilling, type Purchase } from '@lostgradient/billing';
import { defineCatalog, once } from '@lostgradient/billing/catalog';
import { MemoryStorage } from '@lostgradient/storage';

const catalog = defineCatalog({
  application: 'hemitone',
  currency: 'usd',
  features: ['themes'],
  products: {
    themes: {
      name: 'Theme pack',
      taxCode: 'txcd_10302000',
      features: ['themes'],
      prices: { lifetime: once(2500) },
    },
  },
});

createBilling({
  catalog,
  storage: new MemoryStorage(),
  stripe: {
    secretKey: process.env['STRIPE_SECRET_KEY']!,
    webhookSecret: process.env['STRIPE_WEBHOOK_SECRET']!,
  },
  origin: 'https://hemitone.example',
  account: () => null,
  async onPurchase({ accountId, purchaseId, product, price }: Purchase) {
    // Send the receipt, keyed by `purchaseId` so that a repeat sends nothing.
    console.log(accountId, purchaseId, product, price);
  },
});
```

`onPurchase` runs at least once for each paid Checkout Session, and never for a renewal or a plan switch. A one-time purchase is paid when its charge succeeds, or at once if it was free, which leaves no charge, and a subscription when its first invoice is paid. `refresh` calls it after it saves the payment. If it throws, `refresh` still resolves, `onError` gets `purchase-hook-failed`, and each later `refresh` calls it again until it succeeds. Within one process, whatever finds a call running for a purchase waits for that call instead of making another. Telling it of a purchase, reading and saving the record included, is waited for 60 seconds. One still unfinished then is reported as `purchase-hook-failed`: the purchase goes on waiting and the next `refresh` tries again. A call that had begun is left to run, and marks the purchase done if it succeeds after all. So a slow `onPurchase` can run again while it is still going, as it can when two processes refresh the account at once or one stops at the wrong moment. Make it safe to repeat for one `purchaseId`. Don't call `refresh` for that account from inside it. A purchase saved as paid while no `onPurchase` was set is never passed to one added later. One refunded in full, or lost to a dispute, before `onPurchase` was told of it is not passed to it while it stays so. If the buyer owns it again, as when a refund fails or a dispute is decided for you after all, it is passed then. What `onPurchase` handed out is not taken back by a refund.

### Errors

`onError` gets a `BillingError` with a `code`, an `accountId` when there is one, and a message that holds no key, email address or Stripe object. It can change no result.

| `code` | When |
| --- | --- |
| `invalid-record` | A stored record cannot be read. The call rejects and the record is left as it is. |
| `unknown-product` | Stripe holds a purchase of a product the catalog does not have. It gives nothing. |
| `foreign-object` | A customer, subscription or session does not name this application and account. It is not saved. `closeAccount` rejects with it when a recorded customer no longer names the account. |
| `stripe-failed` | Stripe failed during `refresh` or `closeAccount`, which rejects. The message names what was being done, Stripe's error type, code and request id, and never Stripe's own message. |
| `unknown-status` | Stripe reported a subscription or dispute status billing does not know. A dispute counts as open. |
| `charge-unavailable` | Stripe no longer has a charge of a deleted customer. Its last state is kept. |
| `multiple-subscriptions` | The account has two subscriptions that have not ended. |
| `write-conflict` | The record kept changing, so the call rejected after five tries. |
| `refresh-failed` | `refreshStale` could not refresh an account, or the webhook could not act on an event. `refresh` for that account rejects with the reason. `refreshStale` rejects with it, naming no account, when the store failed to move a key. Also reported when the next bill of a discounted plan could not be read. The read goes on, and keeps the saved `nextAmount` if the subscription's product, price and period are as they were, or none. |
| `purchase-hook-failed` | `onPurchase` threw, or telling it of a purchase did not finish within 60 seconds. The next `refresh` calls it again. |
| `catalog-not-pushed` | Stripe's price is missing, differs from the catalog or belongs to another application. Run `billing push`. |
| `checkout-failed` | A checkout, or the way back from one, met a failure of Stripe or the store. |
| `portal-failed` | The portal could not be opened. |
| `paid-after-closing` | A closed account's purchase was paid for. It gives nothing; refund it in Stripe if it is owed. |
| `webhook-misconfigured` | A signed event that is not a thin one reached the webhook, or one named an object Stripe says is missing, so the key and the webhook may belong to different accounts. |

A call also rejects with `invalid-input` for an account id that is empty, longer than 256 bytes of UTF-8 or not valid Unicode, for a feature the catalog does not have, and for a grant, a `limit` or a `before` it cannot accept. A grant for a closed account rejects with `account-closed`, which `onError` never hears.

## Selling

`createBilling` also returns a web service. It takes these options:

- `origin`: the application's address, exactly an HTTPS origin or an HTTP loopback one.
- `basePath`: where the routes are served, `/billing` unless given.
- `account(request)`: who the request is from, as `{ id, email?, canManage }`, or `null`, or a promise of either. `email` is given to Stripe when the account first becomes its customer. For a posted form, the request's body has already been read, so tell who is asking from its headers.
- `signInPage`: a path on the same origin, which gets `returnTo` as a query parameter. Without it, a request with no account is answered 401.
- `promotionCodes`: whether Stripe's checkout has a field for a code, `true` unless given.

| Route | Does |
| --- | --- |
| `POST /checkout` | Takes `price`, such as `pro.monthly`, and `returnTo`, and redirects to Stripe's checkout. |
| `POST /portal` | Takes `returnTo`, and redirects to Stripe's customer portal, where plans change. |
| `GET /return` | Where Stripe's checkout leads back to. It redirects to `returnTo`. |
| `POST /webhook` | Where Stripe sends its events. |

Both posts are ordinary forms of your own pages: a request from another site gets 403, and so does an account whose `canManage` is `false`. A form over 32 KiB gets 413, and one that takes more than 10 seconds to arrive 408. `returnTo` is a path on the same origin of up to 2,048 characters, `/` unless given. The person comes back to it, from a checkout with `billing` added to its query:

| `billing` | Means |
| --- | --- |
| `paid` | Paid, or nothing had to be paid. |
| `processing` | Paid, or being paid, and not settled yet. Also said on the way back from a checkout when Stripe or the store cannot be reached, because they may have paid. |
| `cancelled` | They left Stripe's checkout. |
| `owned` | They already have the one-time product. |
| `disputed` | Its payment is disputed. |
| `failed` | Nothing was paid for, or no checkout or portal could be opened. |

An account has at most one checkout that can be paid: starting another closes the first, whatever it was for. A subscriber who asks for a subscription goes to the portal instead. Stripe is asked for each price by its lookup key, and a press for one that differs from the catalog fails until you run `billing push`. An account whose recorded Stripe customer no longer names it gets `failed` from both routes, until the customer's `application` and `account` metadata are put right. While a deployment changes the catalog or these options, presses answered by both versions can see `failed`, and work when tried again.

A page whose `Content-Security-Policy` has a `form-action` directive must allow `https://checkout.stripe.com` and `https://billing.stripe.com`, because the browser follows the redirect of a form.

### Mounting

In Velveteen, mount the service. It refuses to start unless the application's origin is `origin` and the mount's full path, with the application's base path, is `basePath`.

```typescript
import type { Billing } from '@lostgradient/billing';

declare const billing: Billing;

// Passed to Velveteen's `createApplication`.
export const mounts = { '/billing': billing };
```

In SvelteKit, pass each request on from `src/routes/billing/[...path]/+server.ts`:

```typescript
import type { Billing } from '@lostgradient/billing';

declare const billing: Billing;

export const GET = ({ request }: { request: Request }) => billing.fetch(request);
export const POST = GET;
```

Any other server calls `billing.fetch(request)` for the paths under `basePath`.

### Discount codes

Make coupons and promotion codes in Stripe; `billing push` makes none. Limit each to this application's products, or a code made for one application works in another that shares the account. Cap how often it can be redeemed in all with `max_redemptions`. Stripe has no limit of uses per customer. A promotion code can instead be tied to one `customer`, or restricted with `restrictions.first_time_transaction` to a customer who has [no earlier transaction](https://docs.stripe.com/billing/subscriptions/coupons#limit-by-first-time-order): one who has started a PaymentIntent, even one never paid, or had a trial can't use it. That is per Stripe customer, so someone who opens a new account passes it. A purchase made free has no payment, so it can't be refunded or taken back. It counts as a purchase, and `onPurchase` hears of it. Codes are typed on Stripe's checkout only, not in the portal.

### Webhooks

Stripe tells the application of a payment, refund, dispute or cancellation by sending an event, so what the account has is read again within seconds. Create an [event destination](https://docs.stripe.com/event-destinations) for each deployment that takes thin events, sends exactly `webhookEventTypes` and has the address of the webhook route. Make it in the Dashboard or with a key of your own that may write event destinations. The service's restricted key may not:

```typescript
import { webhookEventTypes } from '@lostgradient/billing';
import { Stripe } from 'stripe';

// A key for setting up, which the running service never holds.
const stripe = new Stripe(process.env['STRIPE_SETUP_KEY']!);
const destination = await stripe.v2.core.eventDestinations.create({
  name: 'hemitone',
  type: 'webhook_endpoint',
  event_payload: 'thin',
  enabled_events: [...webhookEventTypes],
  webhook_endpoint: { url: 'https://hemitone.example/billing/webhook' },
  include: ['webhook_endpoint.signing_secret'],
});
```

Its signing secret, which starts with `whsec_`, is that deployment's `STRIPE_WEBHOOK_SECRET` and `stripe.webhookSecret`. Each deployment has its own.

After setting it up, check it: make a test purchase and read the destination's event deliveries under [Webhooks](https://dashboard.stripe.com/webhooks) in the Dashboard, where each should be answered 200. Events a destination never sends, or that reach another address, leave no trace in your application, so also run `refreshStale` on a schedule.

An event only says that something changed. The route checks its signature, finds the account and reads it from Stripe again, sharing one read among events that arrive together. It answers 500 when it could not, and Stripe sends the event again. It answers 400 without reading a request that has no signature, 413 to a body over 256 KiB and 408 to one that takes more than 10 seconds to arrive. A slow `onPurchase` does not hold up the reads for later events, so what they say is saved. An event's answer still waits for the calls for every purchase waiting when it was read, a running one included, each for up to 60 seconds. Keep `refreshStale` on a schedule for an event that never arrives.

The service and `billing push` each get their own restricted key: the service's is described above, and `billing push` needs write access to Products, Prices and Customer portal only. Give local work and CI a [sandbox](https://docs.stripe.com/sandboxes) of their own, apart from each other, so that one's events and catalog never reach the other. Billing does not use `STRIPE_PUBLISHABLE_KEY`, because nothing of Stripe's runs in your pages.

## Before you sell

- Use a live key in production. A test key lets Stripe's test cards buy real features.
- Put your own sign-in in first. The application in [A whole application](#a-whole-application) has none, so anyone who finds it can pick an account, open its portal and cancel its plan. Until you replace `accounts.ts`, deploy it only with a test key.
- Decide access with `has()`, never from `?billing=paid`, which anyone can type.
- Set Stripe to cancel a subscription or mark it unpaid when its [retries](https://docs.stripe.com/billing/revenue-recovery/smart-retries) end. A plan left `past_due` keeps its features.
- Cap each discount code in total, and restrict one meant for new buyers to them, since Stripe can't count its uses per customer.
- Never use `MemoryStorage` outside tests.
- A refund takes back nothing `onPurchase` handed out. Take it back yourself if it should be.
- Rate limit the billing routes per account. Billing does not, and each press reads Stripe.

## Closing an account

`closeAccount(accountId)` is for an account being deleted. It removes the grants and any saved email address, expires the open checkout, cancels at once every subscription of the account's own Stripe customers, whatever its metadata says, and leaves the account with no features for good. It can be run again, and has to be if it rejects for any reason but `foreign-object`. A subscription Stripe refuses to cancel does not stop the others from being canceled; the call rejects once all have been tried. It does not refund anything, send a last invoice or delete the Stripe customer, so the person can still reach their invoices through the portal. Refund in Stripe if money is owed. A closed account cannot be reopened: someone who comes back gets a new account id.

It rejects with `foreign-object` when a recorded customer still exists in Stripe and no longer names this application and account. Everything else is done, but nothing that customer subscribes to is canceled, because it may now be someone else's. A retry keeps rejecting until the customer's metadata is repaired or the customer is deleted in Stripe, so an automatic job should stop at this code and tell a person, who looks at the customer and cancels what should be canceled.

What stays after closing:

- in your store: the account's record under its account id, with its Stripe customer ids, what was last read of its subscriptions and purchases, the newest checkout and the time it closed; the key that points from each customer to the account id; and its place in the `refreshStale` queue;
- in Stripe: the customer with its email address and the account id in its metadata, and its Checkout Sessions, subscriptions, invoices, charges and disputes.

A call to `onPurchase` that had begun when the account closed can still run or finish afterwards, for a purchase that was really paid, so your hook should check that its own account still exists.

## A whole application

This builds a small Velveteen application on Cloudflare Workers, with a D1 store, that sells one feature as a monthly plan and as a one-time purchase. Two accounts picked by a cookie stand in for your sign-in. Make each file in this order, then follow [Running and deploying it](#running-and-deploying-it).

`package.json` names the packages, and the commands that check, run and deploy.

```json
{
  "name": "billing-consumer",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "bun build.ts",
    "check": "bun build.ts && svelte-check --tsconfig ./tsconfig.json --fail-on-warnings",
    "deploy": "bun build.ts && wrangler deploy",
    "start": "bun build.ts && wrangler dev"
  },
  "dependencies": {
    "@lostgradient/billing": "0.1.0",
    "@lostgradient/cinder": "0.42.0",
    "@lostgradient/storage": "0.1.0",
    "@lostgradient/storage-d1": "0.3.0",
    "@lostgradient/velveteen": "0.11.0",
    "svelte": "5.61.1"
  },
  "devDependencies": {
    "@types/bun": "1.4.4",
    "@types/node": "26.6.6",
    "svelte-check": "4.7.8",
    "typescript": "6.0.3",
    "wrangler": "4.177.0"
  }
}
```

`tsconfig.json` lets each route import its generated `./$types`.

```json
{
  "compilerOptions": {
    "target": "ESNext",
    "module": "Preserve",
    "moduleResolution": "Bundler",
    "lib": ["ESNext", "DOM", "DOM.Iterable"],
    "types": ["bun"],
    "strict": true,
    "noEmit": true,
    "skipLibCheck": false,
    "isolatedModules": true,
    "verbatimModuleSyntax": true,
    "allowImportingTsExtensions": true,
    "rootDirs": ["routes", ".velveteen/types"]
  },
  "include": [
    "*.ts",
    "*.svelte",
    "routes/**/*.ts",
    "routes/**/*.svelte",
    ".velveteen/types/**/*.d.ts"
  ]
}
```

`.gitignore` keeps the keys and what a build makes out of Git.

```gitignore
.dev.vars
.velveteen/
.wrangler/
artifact/
node_modules/
output/
```

`catalog.ts` is what you sell.

```ts file=catalog.ts
import { defineCatalog, monthly, once } from '@lostgradient/billing/catalog';

const catalog = defineCatalog({
  application: 'sketchbook',
  currency: 'usd',
  seller: 'stripe',
  features: ['export'],
  products: {
    pro: {
      name: 'Pro',
      taxCode: 'txcd_10103001',
      features: ['export'],
      prices: { monthly: monthly(1200) },
    },
    'export-pack': {
      name: 'Export pack',
      taxCode: 'txcd_10302000',
      features: ['export'],
      prices: { lifetime: once(2500) },
    },
  },
});

export default catalog;

/** What each feature is called on a page. */
export const featureNames = { export: 'Export your drawings' };
```

`format.ts` says dates and prices in words.

```ts file=format.ts
const longDate = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' });

/** An ISO 8601 time as a date, such as "March 3, 2027". */
export function inWords(time: string): string {
  return longDate.format(new Date(time));
}

/** An amount in cents as money, such as "$12.00". For currencies that have cents. */
export function money(amount: number, currency: string): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amount / 100);
}
```

`standing.ts` says what billing will not sell again, so that the pages agree.

```ts file=standing.ts
import type { PlanState, PurchaseState } from '@lostgradient/billing';

// What keeps something from being sold again. The pages ask here, so that they agree.

/** Whether a plan has not ended. Billing starts no second subscription beside one. */
export function isLive(
  plan: PlanState | null | undefined,
): plan is PlanState & { status: Exclude<PlanState['status'], 'ended'> } {
  return plan != null && plan.status !== 'ended';
}

/**
 * How the purchase of a product that billing will not sell again stands, or `undefined` when it
 * would sell it, as it does once every purchase has been refunded or lost to a dispute.
 */
export function held(purchases: PurchaseState[], product: string) {
  const statuses = purchases
    .filter((purchase) => purchase.product === product)
    .map((purchase) => purchase.status);
  return (['owned', 'processing', 'disputed'] as const).find((status) => statuses.includes(status));
}
```

`accounts.ts` is where your sign-in goes. Until then, anyone can pick either account, and a visitor who has picked neither is not signed in.

```ts file=accounts.ts
/** Who is looking. */
export interface Account {
  id: string;
  name: string;
}

// These two accounts and a cookie stand in for sign-in. Put your own sign-in here before you sell.
export const accounts: [Account, Account] = [
  { id: 'account-1', name: 'Ada' },
  { id: 'account-2', name: 'Grace' },
];

/** The account the cookie names, or `null` for a visitor who has not picked one. */
export function signedIn(cookie: string | undefined): Account | null {
  return accounts.find((account) => account.id === cookie) ?? null;
}
```

`account-buttons.svelte` picks an account and signs out.

```svelte
<script lang="ts">
  import { Button } from '@lostgradient/cinder/button';
  import { ButtonGroup } from '@lostgradient/cinder/button-group';
  import { Stack } from '@lostgradient/cinder/stack';

  import { accounts, type Account } from './accounts.ts';

  let { account }: { account: Account | null | undefined } = $props();
  const label = $derived(account ? 'Signed in as' : 'Sign in as');
</script>

{#snippet choices()}
  {#each accounts as choice (choice.id)}
    <Button
      type="submit"
      name="account"
      value={choice.id}
      size="sm"
      variant={choice.id === account?.id ? 'primary' : 'secondary'}
      {...account ? { 'aria-pressed': choice.id === account.id } : {}}
    >
      {choice.name}
    </Button>
  {/each}
{/snippet}

<Stack direction="row" align="center" justify="center" wrap gap="var(--cinder-space-2)">
  <form method="post" action="/account">
    <Stack direction="row" align="center" gap="var(--cinder-space-2)">
      <span>{label}</span>
      {#if account}
        <!-- One of them is picked, so they are shown as one control. -->
        <ButtonGroup {label}>{@render choices()}</ButtonGroup>
      {:else}
        {@render choices()}
      {/if}
    </Stack>
  </form>
  {#if account}
    <form method="post" action="/sign-out">
      <Button type="submit" size="sm" variant="ghost">Sign out</Button>
    </form>
  {/if}
</Stack>
```

`app.d.ts` types what the Worker puts on each request.

```ts file=app.d.ts
import type { Billing } from '@lostgradient/billing';
import type { Account } from './accounts.ts';

declare global {
  // What the `handle` hook in `worker.ts` puts on every request.
  interface VelveteenLocals {
    account: Account | null;
    accounts: readonly Account[];
    billing: Billing<'export'>;
  }
}
```

`generated.d.ts` types the two modules the build generates.

```ts file=generated.d.ts
// What `build.ts` generates, so that the Worker type-checks before the first build.
declare module '*/velveteen-manifest.js' {
  export const manifest: import('@lostgradient/velveteen/server').ApplicationOptions['generation']['manifest'];
}

declare module '*/velveteen-registry.js' {
  export const registry: import('@lostgradient/velveteen/server').ApplicationOptions['registry'];
}
```

`worker.ts` makes billing, mounts its routes at `/billing` and sends the content security policy with every page. A button pressed by a visitor who has not picked an account leads to the plan page, which asks them to. Once a day its `scheduled` handler reads Stripe again for what an event did not say.

```ts file=worker.ts
import { createBilling } from '@lostgradient/billing';
import { D1Storage, migrate, type D1Database } from '@lostgradient/storage-d1';
import {
  createApplication,
  fetchAssetSource,
  type AssetFetcher,
  type BackgroundContext,
} from '@lostgradient/velveteen/server';

import { accounts, signedIn } from './accounts.ts';
import catalog from './catalog.ts';
import { manifest } from './velveteen-manifest.js';
import { registry } from './velveteen-registry.js';

interface Environment {
  ASSETS: AssetFetcher;
  DB: D1Database;
  PUBLIC_ORIGIN: string;
  STRIPE_SECRET_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
}

// A form on these pages may only lead back here, or on to Stripe, and no other site may frame them.
const POLICY = [
  "form-action 'self' https://checkout.stripe.com https://billing.stripe.com",
  "frame-ancestors 'none'",
].join('; ');

async function start(env: Environment) {
  await migrate(env.DB);
  const billing = createBilling({
    catalog,
    storage: new D1Storage(env.DB),
    origin: env.PUBLIC_ORIGIN,
    stripe: { secretKey: env.STRIPE_SECRET_KEY, webhookSecret: env.STRIPE_WEBHOOK_SECRET },
    // Where a visitor who has not picked an account is sent when they press a button.
    signInPage: '/plan',
    account: (request) => {
      const cookie = /(?:^|; )account=([^;]*)/.exec(request.headers.get('cookie') ?? '');
      const account = signedIn(cookie?.[1]);
      return account && { id: account.id, canManage: true };
    },
    // What goes wrong is read in the Worker's log.
    onError: (error) => console.error(error.code, error.accountId, error.message),
  });
  const application = await createApplication({
    publicOrigin: env.PUBLIC_ORIGIN,
    generation: { directory: '', manifest },
    registry,
    assets: fetchAssetSource(env.ASSETS),
    mounts: { '/billing': billing },
    hooks: {
      handle: ({ event, resolve }) => {
        event.setHeaders({ 'content-security-policy': POLICY });
        event.locals.account = signedIn(event.cookies.get('account'));
        event.locals.accounts = accounts;
        event.locals.billing = billing;
        return resolve(event);
      },
    },
  });
  return { application, billing };
}

let started: ReturnType<typeof start> | undefined;

/** Starts once for every request, and again if starting failed. */
function running(env: Environment, context: BackgroundContext) {
  started ??= start(env).catch((error: unknown) => {
    started = undefined;
    throw error;
  });
  // A visitor who leaves must not take the start with them, since every later request waits on it.
  context.waitUntil(started);
  return started;
}

export default {
  async fetch(request: Request, env: Environment, context: BackgroundContext): Promise<Response> {
    const { application } = await running(env, context);
    return application.fetch(request, context);
  },
  // Reads again what a missed event left wrong, for the 100 accounts read longest ago.
  // `wrangler.jsonc` says when.
  async scheduled(
    _controller: unknown,
    env: Environment,
    context: BackgroundContext,
  ): Promise<void> {
    const { billing } = await running(env, context);
    await billing.refreshStale({ limit: 100 });
  },
};
```

`routes/+layout.server.ts` gives every page the account, its own path and what billing said on the way back from Stripe.

```ts
import type { ServerLoadEvent } from '@lostgradient/velveteen/server';

export function load({ locals, url }: ServerLoadEvent) {
  return {
    account: locals.account,
    path: url.pathname,
    // What billing added on the way back from Stripe. Anyone can type it, so it decides nothing.
    outcome: url.searchParams.get('billing'),
  };
}
```

`routes/+layout.svelte` holds the navigation, the signed-in account, each page’s title and, under it, that message.

```svelte
<script lang="ts">
  import '@lostgradient/cinder/styles';
  import { Alert } from '@lostgradient/cinder/alert';
  import { Container } from '@lostgradient/cinder/container';
  import { Navigation } from '@lostgradient/cinder/navigation';
  import { NavigationItem } from '@lostgradient/cinder/navigation-item';
  import { PageHeader } from '@lostgradient/cinder/page-header';
  import { Stack } from '@lostgradient/cinder/stack';

  import AccountButtons from '../account-buttons.svelte';
  import type { LayoutProps } from './$types';

  let { data, children }: LayoutProps = $props();

  const pages = [
    { href: '/', label: 'Pricing', description: 'Pay each month, or buy once and keep it.' },
    { href: '/plan', label: 'Your plan' },
    { href: '/export', label: 'Export' },
  ];
  const current = $derived(pages.find((page) => page.href === data.path));

  const outcomes = new Map<string, ['success' | 'neutral' | 'warning' | 'danger', string]>([
    ['paid', ['success', 'Thank you for your payment.']],
    ['processing', ['neutral', 'Your payment is still processing.']],
    ['cancelled', ['neutral', 'You left checkout, and nothing was charged.']],
    ['owned', ['neutral', 'You already have this.']],
    ['disputed', ['warning', 'That payment is disputed.']],
    // A checkout or portal that would not open, and a payment that did not go through.
    ['failed', ['danger', 'Billing could not finish that, and nothing was charged. Try again.']],
  ]);
  const outcome = $derived(outcomes.get(data.outcome ?? ''));
</script>

<!-- The navigation pads itself, so this adds only what lines it up with the page below. -->
<Container maxWidth="narrow" centered style="padding-inline: var(--cinder-space-1)">
  <!-- No fill of its own, which in dark would stop at the column's edges. -->
  <Navigation overflow="wrap" divided={false} style="background: transparent">
    {#snippet items({ variant })}
      {#each pages as page (page.href)}
        <NavigationItem {variant} href={page.href} active={data.path === page.href}>
          {page.label}
        </NavigationItem>
      {/each}
    {/snippet}
    {#snippet actions()}
      {#if data.account}
        <AccountButtons account={data.account} />
      {/if}
    {/snippet}
  </Navigation>
</Container>

<Container as="main" maxWidth="narrow" centered padded style="padding-block: var(--cinder-space-6)">
  <Stack gap="var(--cinder-space-5)">
    <!-- The title comes first, so that it is at the same height on every page. -->
    {#if current}
      <PageHeader
        title={current.label}
        {...current.description ? { description: current.description } : {}}
      />
    {/if}
    {#if outcome}
      <Alert variant={outcome[0]}>{outcome[1]}</Alert>
    {/if}
    {@render children()}
  </Stack>
</Container>
```

`routes/account/+server.ts` remembers which account was picked, and refuses any other.

```ts
import { error, redirect, type RequestEvent } from '@lostgradient/velveteen/server';

// Stands in for signing in: it remembers which of the two accounts was picked.
export async function POST({ request, cookies, locals, url }: RequestEvent) {
  // A body that is not a form names no account.
  const form = await request.formData().catch(() => undefined);
  const account = locals.accounts?.find(({ id }) => id === form?.get('account'));
  if (!account) error(400, 'There is no such account.');
  // Some browsers drop a secure cookie from http://localhost, where you run this.
  const secure = url.protocol === 'https:';
  cookies.set('account', account.id, { path: '/', httpOnly: true, secure, sameSite: 'lax' });
  redirect(303, '/plan');
}
```

`routes/sign-out/+server.ts` forgets it.

```ts
import { redirect, type RequestEvent } from '@lostgradient/velveteen/server';

export function POST({ cookies, url }: RequestEvent) {
  const secure = url.protocol === 'https:';
  cookies.delete('account', { path: '/', httpOnly: true, secure, sameSite: 'lax' });
  redirect(303, '/');
}
```

`routes/+page.server.ts` reads what the account has, so that the pricing page does not offer it again.

```ts
import { error, type ServerLoadEvent } from '@lostgradient/velveteen/server';

export async function load({ locals: { account, billing } }: ServerLoadEvent) {
  if (!billing) error(500, 'The handle hook did not run.');
  // What the account has, so that no card offers it again.
  return { summary: account ? await billing.summary(account.id) : null };
}
```

`routes/+page.svelte` is the pricing page. A card offers to buy with an ordinary form that posts to billing, or marks what the account has and leads to its plan.

```svelte
<script lang="ts">
  import type { PlanStatus } from '@lostgradient/billing';
  import { Grid } from '@lostgradient/cinder/grid';
  import { PricingCard } from '@lostgradient/cinder/pricing-card';

  import catalog, { featureNames } from '../catalog.ts';
  import { inWords, money } from '../format.ts';
  import { held, isLive } from '../standing.ts';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();

  const { pro, 'export-pack': pack } = catalog.products;

  /** A card that offers to buy. */
  function offer(price: string, callToActionLabel: string, caveat?: string) {
    const fields = { price, returnTo: '/plan' };
    return {
      callToActionLabel,
      formAction: { action: '/billing/checkout', fields },
      ...(caveat ? { caveat } : {}),
    };
  }

  /** A card for what the account has already, which leads to it instead. */
  function had(selectedLabel: string, callToActionLabel: string, caveat?: string) {
    return {
      selected: true,
      selectedLabel,
      callToActionLabel,
      href: '/plan',
      ...(caveat ? { caveat } : {}),
    };
  }

  const planLabels: Record<Exclude<PlanStatus, 'ended'>, string> = {
    active: 'Active',
    ending: 'Ending',
    'payment-problem': 'Payment problem',
    processing: 'Processing',
  };

  const purchases = $derived(data.summary?.purchases ?? []);
  const packStatus = $derived(held(purchases, 'export-pack'));
  // Whether what the account has opens exporting now.
  const opens = $derived(data.summary?.features.includes('export') ?? false);

  const proCard = $derived.by(() => {
    const plan = data.summary?.plan;
    const ends = plan?.endsAt ? inWords(plan.endsAt) : undefined;
    if (!isLive(plan)) {
      const caveat =
        packStatus === 'owned' && opens
          ? 'Your export pack already includes this.'
          : ends && `Your plan ended on ${ends}.`;
      return offer('pro.monthly', 'Get Pro', caveat);
    }
    const caveat =
      plan.status === 'payment-problem'
        ? 'Your last payment did not go through.'
        : ends && `Your plan ends on ${ends}.`;
    return had(planLabels[plan.status], 'See your plan', caveat);
  });

  const packLabels = { owned: 'Yours', processing: 'Processing', disputed: 'Disputed' };

  const packCard = $derived.by(() => {
    if (packStatus) {
      const caveat = packStatus === 'disputed' ? 'This payment is disputed.' : undefined;
      return had(packLabels[packStatus], 'See your purchase', caveat);
    }
    // A purchase that no longer stands was refunded, or lost to a dispute.
    const reversed = purchases.some((purchase) => purchase.product === 'export-pack')
      ? 'Your earlier purchase was refunded or reversed.'
      : undefined;
    const onPlan = isLive(data.summary?.plan) && opens;
    const keeps = onPlan ? 'Keeps exporting if your plan ends.' : undefined;
    const caveat = [reversed, keeps].filter(Boolean).join(' ');
    return offer('export-pack.lifetime', 'Buy the pack', caveat);
  });
</script>

<svelte:head>
  <title>Pricing</title>
</svelte:head>

<Grid minItemWidth="16rem" gap="var(--cinder-space-4)">
  <PricingCard
    headingLevel={2}
    name={pro.name}
    price={money(pro.prices.monthly.amount, catalog.currency)}
    period="a month"
    features={pro.features.map((feature) => featureNames[feature])}
    {...proCard}
  />
  <PricingCard
    headingLevel={2}
    name={pack.name}
    price={money(pack.prices.lifetime.amount, catalog.currency)}
    period="once"
    features={pack.features.map((feature) => featureNames[feature])}
    {...packCard}
  />
</Grid>
```

`routes/plan/+page.server.ts` reads what the account has from the store, without asking Stripe.

```ts
import { error, type ServerLoadEvent } from '@lostgradient/velveteen/server';

export async function load({ locals: { account, billing } }: ServerLoadEvent) {
  if (!billing) error(500, 'The handle hook did not run.');
  return { summary: account ? await billing.summary(account.id) : null };
}
```

`routes/plan/+page.svelte` shows the plan and the one-time purchases.

```svelte
<script lang="ts">
  import type { PlanState, PurchaseState, PurchaseStatus } from '@lostgradient/billing';
  import { Button } from '@lostgradient/cinder/button';
  import { EmptyState } from '@lostgradient/cinder/empty-state';
  import { GroupedList } from '@lostgradient/cinder/grouped-list';
  import { GroupedListItem } from '@lostgradient/cinder/grouped-list-item';
  import { PlanSummary } from '@lostgradient/cinder/plan-summary';

  import AccountButtons from '../../account-buttons.svelte';
  import catalog, { featureNames } from '../../catalog.ts';
  import { inWords, money } from '../../format.ts';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();

  // A purchase that is yours needs no word beside it.
  const statuses: Record<PurchaseStatus, string> = {
    owned: '',
    processing: 'Processing',
    disputed: 'Disputed',
    // Billing calls a dispute that was lost `refunded` too.
    refunded: 'Refunded or reversed',
  };

  /** What a purchase that is yours gives, named as the pages name it. */
  function gives(purchase: PurchaseState): string {
    if (purchase.status !== 'owned') return '';
    const product = Object.entries(catalog.products).find(
      ([name]) => name === purchase.product,
    )?.[1];
    return (product?.features ?? []).map((feature) => `${featureNames[feature]}. `).join('');
  }

  function shown(plan: PlanState) {
    const every = plan.price.interval === 'monthly' ? 'a month' : 'a year';
    const date = plan.renewsAt ?? plan.endsAt;
    const product = Object.entries(catalog.products).find(([name]) => name === plan.product)?.[1];
    // What the account has now: a plan that has ended or is not being paid for may give nothing.
    const has = plan.status === 'ended' ? [] : (data.summary?.features ?? []);
    return {
      name: plan.name,
      price: `${money(plan.price.amount, plan.price.currency)} ${every}`,
      status: plan.status,
      features: (product?.features ?? [])
        .filter((feature) => has.includes(feature))
        .map((feature) => featureNames[feature]),
      ...(date === undefined ? {} : { date: inWords(date) }),
    };
  }

  /** What to say when a discount makes the next bill differ from the price. */
  function nextBill(plan: PlanState) {
    const { nextAmount, renewsAt, price } = plan;
    if (nextAmount === undefined || renewsAt === undefined) return {};
    const amount = money(nextAmount, price.currency);
    const date = inWords(renewsAt);
    // Less than the price is a discount. Anything else is only said.
    const sentence =
      nextAmount < price.amount
        ? `Your discount makes the next bill ${amount} before tax, on ${date}.`
        : `Renews on ${date} for ${amount} before tax.`;
    return { statusDescription: () => sentence };
  }

  const plan = $derived(data.summary?.plan);
  const purchases = $derived(data.summary?.purchases ?? []);
</script>

<svelte:head>
  <title>Your plan</title>
</svelte:head>

{#snippet bought()}
  <GroupedList header="One-time purchases">
    {#each purchases as purchase (purchase.id)}
      <GroupedListItem>
        {#snippet title()}{purchase.name}{/snippet}
        {#snippet subtitle()}{gives(purchase)}Bought {inWords(purchase.purchasedAt)}{/snippet}
        {#snippet trailing()}{statuses[purchase.status]}{/snippet}
      </GroupedListItem>
    {/each}
  </GroupedList>
{/snippet}

{#if !data.summary}
  <EmptyState headingLevel={2} title="Pick an account" description="Then you can see its plan.">
    {#snippet action()}<AccountButtons account={null} />{/snippet}
  </EmptyState>
{:else if plan}
  <PlanSummary
    plan={shown(plan)}
    manageAction={{ action: '/billing/portal', fields: { returnTo: '/plan' } }}
    {...plan.status === 'payment-problem' ? { manageLabel: 'Update payment method' } : {}}
    {...nextBill(plan)}
  />
  {#if purchases.length > 0}
    {@render bought()}
  {/if}
{:else if purchases.length > 0}
  {@render bought()}
  <GroupedList header="Monthly plan">
    <GroupedListItem>
      {#snippet title()}No monthly plan{/snippet}
      {#snippet action()}<Button href="/" size="sm" variant="secondary">See pricing</Button
        >{/snippet}
    </GroupedListItem>
  </GroupedList>
{:else}
  <PlanSummary emptyCallToAction={{ label: 'See pricing', href: '/' }} />
{/if}
```

`routes/export/drawing/+server.ts` is what the feature protects: it asks `has` itself, and answers 403 without it.

```ts
import { error, type RequestEvent } from '@lostgradient/velveteen/server';

// Stands in for a drawing somebody saved.
const DRAWING = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">
  <circle cx="5" cy="5" r="4" />
</svg>
`;

export async function GET({ locals: { account, billing } }: RequestEvent) {
  if (!billing) error(500, 'The handle hook did not run.');
  // This is what keeps the drawing from a locked account. A page that leaves out the link does not.
  // A real drawing must also belong to the account asking: `has` only says that it may export.
  if (!account || !(await billing.has(account.id, 'export'))) error(403, 'Exporting is not open.');
  return new Response(DRAWING, {
    headers: {
      'content-type': 'image/svg+xml',
      'content-disposition': 'attachment; filename="drawing.svg"',
      // Never kept, so that what was open yesterday is asked about again today.
      'cache-control': 'private, no-store',
    },
  });
}
```

`routes/export/+page.server.ts` decides on the server whether the feature is open.

```ts
import { error, type ServerLoadEvent } from '@lostgradient/velveteen/server';

export async function load({ locals: { account, billing } }: ServerLoadEvent) {
  if (!billing) error(500, 'The handle hook did not run.');
  // `null` is a visitor who has not picked an account.
  if (!account) return { open: null, summary: null };
  // Decide access on the server, and send a locked account nothing it has not paid for. The
  // summary says why it is locked.
  return {
    open: await billing.has(account.id, 'export'),
    summary: await billing.summary(account.id),
  };
}
```

`routes/export/+page.svelte` offers the download, or says what would open it.

```svelte
<script lang="ts">
  import { Alert } from '@lostgradient/cinder/alert';
  import { Button } from '@lostgradient/cinder/button';
  import { EmptyState } from '@lostgradient/cinder/empty-state';
  import { Link } from '@lostgradient/cinder/link';
  import { UpgradePrompt } from '@lostgradient/cinder/upgrade-prompt';

  import AccountButtons from '../../account-buttons.svelte';
  import catalog from '../../catalog.ts';
  import { money } from '../../format.ts';
  import { held, isLive } from '../../standing.ts';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();

  const { pro, 'export-pack': pack } = catalog.products;

  const plan = $derived(data.summary?.plan);
  const livePlan = $derived(isLive(plan) ? plan : undefined);
  const standing = $derived(held(data.summary?.purchases ?? [], 'export-pack'));

  /** Why exporting is off, when something the account already has explains it. */
  const why = $derived.by(() => {
    if (livePlan?.status === 'processing') {
      return `Your payment for ${pro.name} is still processing, so exporting is off.`;
    }
    if (livePlan) {
      return `Your last payment for ${pro.name} did not go through, so exporting is off.`;
    }
    if (standing === 'processing') {
      return 'Your export pack payment is still processing, so exporting is off.';
    }
    if (standing === 'disputed') {
      return 'Your export pack payment is disputed, so exporting is off.';
    }
    return undefined;
  });
</script>

<svelte:head>
  <title>Export</title>
</svelte:head>

{#if !data.summary}
  <EmptyState headingLevel={2} title="Sign in to export your drawings">
    {#snippet action()}<AccountButtons account={null} />{/snippet}
  </EmptyState>
{:else if data.open}
  <Alert variant="success">
    Exporting is open. Your drawings are ready.
    {#snippet actions()}
      <Button href="/export/drawing" download="drawing.svg" variant="primary" size="sm">
        Download a drawing
      </Button>
    {/snippet}
  </Alert>
{:else}
  {#if why}
    <Alert variant="warning">
      {why}
      {#snippet actions()}
        <Button href="/plan" size="sm" variant="secondary">
          {livePlan ? 'See your plan' : 'See your purchase'}
        </Button>
      {/snippet}
    </Alert>
  {:else}
    <UpgradePrompt
      headingLevel={2}
      title="Unlock exporting"
      reason="Save your drawings as image files."
      planName={pro.name}
      price={`${money(pro.prices.monthly.amount, catalog.currency)} a month`}
      callToActionLabel="Get Pro"
      formAction={{
        action: '/billing/checkout',
        fields: { price: 'pro.monthly', returnTo: '/export' },
      }}
    />
  {/if}
  <!-- What else would open it, or how what the account also has stands. -->
  {#if !standing}
    <p>
      Or <Link href="/" underline="always">buy the export pack</Link> once for
      {money(pack.prices.lifetime.amount, catalog.currency)}.
    </p>
  {:else if standing !== 'owned'}
    <!-- A pack that is owned and opens nothing, as after an account is closed, gets no line. -->
    {#if livePlan}
      <p>
        Your export pack is {standing}.
        <Link href="/plan" underline="always">See your purchase</Link>.
      </p>
    {:else}
      <p>
        Or <Link href="/" underline="always">get {pro.name}</Link> for
        {money(pro.prices.monthly.amount, catalog.currency)} a month.
      </p>
    {/if}
  {/if}
{/if}
```

`build.ts` generates the route types, builds the pages and bundles the Worker.

```ts file=build.ts
import { buildProduction } from '@lostgradient/velveteen/build';
import { buildRouteManifest } from '@lostgradient/velveteen/routing';
import { generateRouteTypes } from '@lostgradient/velveteen/types';
import { cp, mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const project = import.meta.dir;
const routesDirectory = join(project, 'routes');
const artifact = join(project, 'artifact');

// The `./$types` that each route imports.
await generateRouteTypes(await buildRouteManifest(routesDirectory), {
  outputDirectory: join(project, '.velveteen/types'),
});

const generation = await buildProduction({
  projectDirectory: project,
  routesDirectory,
  outputDirectory: join(project, 'output'),
  runtime: 'workers',
});

await rm(artifact, { recursive: true, force: true });
const bundle = await Bun.build({
  entrypoints: [join(project, 'worker.ts')],
  outdir: join(artifact, 'worker'),
  target: 'node',
  format: 'esm',
  conditions: ['workerd', 'worker'],
  external: ['node:*', 'cloudflare:*'],
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [
    {
      name: 'velveteen-generation',
      setup(builder) {
        builder.onResolve({ filter: /^\.\/velveteen-(manifest|registry)\.js$/ }, ({ path }) => ({
          path: join(generation.directory, path),
        }));
      },
    },
  ],
});
if (!bundle.success) throw new AggregateError(bundle.logs, 'The Worker did not bundle');

// The files a browser may ask for, at the paths they are asked for.
for (const asset of generation.manifest.assets) {
  const destination = join(artifact, 'public', asset.url);
  await mkdir(dirname(destination), { recursive: true });
  await cp(join(generation.directory, asset.file), destination);
}
```

`wrangler.jsonc` names the Worker, its files, its D1 database, its schedule and its address.

```jsonc
{
  "name": "billing-consumer",
  "main": "artifact/worker/worker.js",
  "no_bundle": true,
  "compatibility_date": "2026-01-01",
  "compatibility_flags": ["nodejs_compat"],
  "assets": { "directory": "artifact/public", "binding": "ASSETS" },
  // Without a database id, the first `wrangler deploy` makes the database.
  "d1_databases": [{ "binding": "DB", "database_name": "billing-consumer" }],
  // Once a day, the `scheduled` handler reads Stripe again for what an event did not say.
  "triggers": { "crons": ["17 4 * * *"] },
  // The one address the application answers at. A deployment names its own.
  "vars": { "PUBLIC_ORIGIN": "http://localhost:8787" },
}
```

## Running and deploying it

You need [Bun](https://bun.com) 1.4.4 or later, a [Stripe sandbox](https://docs.stripe.com/sandboxes) with its secret key and, to deploy, a Cloudflare account. In the folder that holds the files above, install the packages and push the catalog to the sandbox:

```sh
bun install
STRIPE_SECRET_KEY=sk_test_... bunx --bun billing push --catalog catalog.ts
```

To run it on your machine, put the sandbox's key and a webhook signing secret in `.dev.vars`, which Git ignores:

```sh
STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
```

Stripe can't send events to your machine, so any value of 16 or more characters after `whsec_` will do there. A payment shows when checkout sends you back, and a later refund or cancellation does not show. `bun run start` then serves http://localhost:8787 with a D1 database of its own, whose tables the application makes when it starts. `bun run check` type-checks it, pages included.

Before you deploy, know that this copy has no real sign-in: anyone who finds it can pick an account, open its portal and cancel its plan. Replace `accounts.ts` with your own sign-in first, or deploy only with a test key.

The Worker takes two secrets. For `STRIPE_SECRET_KEY`, make the service's [restricted key](#what-an-account-has-paid-for), which may do less than the sandbox's secret key. `STRIPE_WEBHOOK_SECRET` comes from an event destination that needs the Worker's address, so until there is one give it a random value, which this prints:

```sh
bun -e "console.log('whsec_' + crypto.randomUUID())"
```

Then sign in to Cloudflare, set the two secrets and deploy the Worker under its address:

```sh
bunx wrangler login
bunx wrangler secret put STRIPE_SECRET_KEY
bunx wrangler secret put STRIPE_WEBHOOK_SECRET
bun run deploy --var PUBLIC_ORIGIN:https://billing-consumer.your-subdomain.workers.dev
```

The first deploy makes the D1 database, and each one sets the daily schedule. `PUBLIC_ORIGIN` is the address your Worker really has, with no slash at the end: the application answers only there. Pass it every time you deploy, or put it in `vars` in `wrangler.jsonc` and give `.dev.vars` a `PUBLIC_ORIGIN=http://localhost:8787` line for your machine.

One scheduled run reads a fixed number of accounts, the 100 read longest ago, so as you gain accounts, change `triggers.crons` in `wrangler.jsonc` to run it more often. Reading one account takes at least four requests to Stripe. Cloudflare's paid plan has room for 100 accounts in a run. Its free plan allows 50 [subrequests](https://developers.cloudflare.com/workers/platform/limits/#subrequests) in one run, so lower the limit in `worker.ts` to 5 there.

Last, create the [event destination](#webhooks) with your address followed by `/billing/webhook`, and run `bunx wrangler secret put STRIPE_WEBHOOK_SECRET` again with its signing secret. Until then Stripe's events are refused. Read [Before you sell](#before-you-sell) before you use a live key.

## Testing

`createStripeStandIn()` answers the Stripe SDK's own requests in memory, in Bun and in workerd. It covers products, prices, lookup keys, customer portal configurations and sessions, customers, Checkout Sessions, subscriptions, invoices, charges, disputes, coupons, promotion codes, idempotency keys and Stripe's errors for them. It refuses any other path or parameter, and a value it can tell is wrong. It does not know Stripe's tax codes, so it accepts any string as one.

It also does what only a buyer, a bank or Stripe can: `completeSession`, `settlePayment`, `renewSubscription`, `failSubscription`, `endSubscription`, `setSubscriptionStatus`, `switchSubscription`, `refund`, `openDispute`, `settleDispute`, `deleteCustomer` and `setMetadata`. `failNextPost` makes it answer 500 to the next `POST`, and replay that for the request's idempotency key. Give it the same `now` as `createBilling` to control both clocks.

```typescript
import { createStripeStandIn } from '@lostgradient/billing/testing';
import { Stripe } from 'stripe';

const standIn = createStripeStandIn();
const stripe = new Stripe('sk_test_stand_in', {
  httpClient: Stripe.createFetchHttpClient(standIn.fetch as typeof fetch),
});
await stripe.products.create({ name: 'Pro' });
```

The stand-in can differ from Stripe. `bun run --filter '@lostgradient/billing' test:sandbox` runs against the test account named by `STRIPE_SECRET_KEY`: first a push, then real test payments, renewals on test clocks, slow bank payments, a dispute and a refund, printing one line for each that compares the summary with the expected one. It takes some minutes. The key then also needs write access to everything it touches, so use the account's test secret key. It refuses a live key, deletes or archives what it made and runs in no CI job.
