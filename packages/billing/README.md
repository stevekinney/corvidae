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

A refund or a dispute of a subscription payment does not end the plan, because a refund can be a courtesy. When it should end, cancel the subscription in Stripe as well. So that a disputed payment ends it without you, turn on [Manage disputed payments](https://docs.stripe.com/billing/subscriptions/cancel#configure-automatic-cancellation-after-a-dispute) in the Dashboard, under Billing's [automatic collection settings](https://dashboard.stripe.com/settings/billing/automatic), and choose to cancel the subscription. Stripe does this only for card payments disputed in full, and not on test clocks.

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

`onPurchase` runs at least once for each paid Checkout Session, and never for a renewal or a plan switch. A one-time purchase is paid when its charge succeeds, or at once if it was free, which leaves no charge, and a subscription when its first invoice is paid. `refresh` calls it after it saves the payment. If it throws, `refresh` still resolves, `onError` gets `purchase-hook-failed`, and each later `refresh` calls it again until it succeeds. Within one process, whatever finds a call running for a purchase waits for that call instead of making another. Telling it of a purchase, reading and saving the record included, is waited for 60 seconds. One still unfinished then is reported as `purchase-hook-failed`: the purchase goes on waiting and the next `refresh` tries again. A call that had begun is left to run, and marks the purchase done if it succeeds after all. So a slow `onPurchase` can run again while it is still going, as it can when two processes refresh the account at once or one stops at the wrong moment. Make it safe to repeat for one `purchaseId`. Don't call `refresh` for that account from inside it. A purchase saved as paid while no `onPurchase` was set is never passed to one added later. One refunded in full, or lost to a dispute, before `onPurchase` was told of it is never passed to it either. What `onPurchase` handed out is not taken back by a refund.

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

Both posts are ordinary forms of your own pages: a request from another site gets 403, and so does an account whose `canManage` is `false`. A form over 16 KiB gets 413, and one that takes more than 10 seconds to arrive 408. `returnTo` is a path on the same origin of up to 2,048 characters, `/` unless given. The person comes back to it, from a checkout with `billing` added to its query:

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

Make coupons and promotion codes in Stripe; `billing push` makes none. Limit each to this application's products, or a code made for one application works in another that shares the account, and to a number of uses. A purchase made free has no payment, so it can't be refunded or taken back. It counts as a purchase, and `onPurchase` hears of it. Codes are typed on Stripe's checkout only, not in the portal.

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
- Decide access with `has()`, never from `?billing=paid`, which anyone can type.
- Set Stripe to cancel a subscription or mark it unpaid when its [retries](https://docs.stripe.com/billing/revenue-recovery/smart-retries) end. A plan left `past_due` keeps its features.
- Limit each discount code per customer as well as in total.
- Never use `MemoryStorage` outside tests.
- A refund takes back nothing `onPurchase` handed out. Take it back yourself if it should be.
- Rate limit the billing routes per account. Billing does not, and each press reads Stripe.

## Closing an account

`closeAccount(accountId)` is for an account being deleted. It removes the grants and any saved email address, expires the open checkout, cancels at once every subscription of the account's own Stripe customers, whatever its metadata says, and leaves the account with no features for good. It can be run again, and has to be if it rejects. A subscription Stripe refuses to cancel does not stop the others from being canceled; the call rejects once all have been tried. It does not refund anything, send a last invoice or delete the Stripe customer, so the person can still reach their invoices through the portal. Refund in Stripe if money is owed. A closed account cannot be reopened: someone who comes back gets a new account id.

It rejects with `foreign-object` when a recorded customer still exists in Stripe and no longer names this application and account. Everything else is done, but nothing that customer subscribes to is canceled, because it may now be someone else's. Look at it in Stripe, and cancel what should be canceled.

What stays after closing:

- in your store: the account's record under its account id, with its Stripe customer ids, what was last read of its subscriptions and purchases, the newest checkout and the time it closed; the key that points from each customer to the account id; and its place in the `refreshStale` queue;
- in Stripe: the customer with its email address and the account id in its metadata, and its Checkout Sessions, subscriptions, invoices, charges and disputes.

A call to `onPurchase` that had begun when the account closed can still run or finish afterwards, for a purchase that was really paid, so your hook should check that its own account still exists.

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
