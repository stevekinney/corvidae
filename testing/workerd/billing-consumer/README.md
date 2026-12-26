# Selling a feature with billing

A small Velveteen application on Cloudflare Workers that sells one feature two ways: a monthly plan, or a one-time purchase. The guide in the [billing README](../../../packages/billing/README.md#a-whole-application) builds it file by file. Copy this folder to start your own.

Two accounts, picked at the top of each page, stand in for sign-in. Anyone can pick either one, so put your own sign-in in `accounts.ts` before you sell anything.

## Run it

You need a [Stripe sandbox](https://docs.stripe.com/sandboxes) and its secret key.

```sh
bun install
STRIPE_SECRET_KEY=sk_test_... bunx --bun billing push --catalog catalog.ts
```

Put the sandbox's key and a webhook signing secret in `.dev.vars`, which Git ignores:

```sh
STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
```

`bun run start` then serves http://localhost:8787 with a D1 database of its own. The application makes its tables when it starts.

Stripe can't send events to your machine, so locally a payment shows up when checkout sends you back, and a later refund or cancellation doesn't. Until the deployment below has an event destination, any `whsec_` value of 16 or more characters after the prefix starts the application.

## Deploy it

```sh
bunx wrangler login
bunx wrangler secret put STRIPE_SECRET_KEY
bunx wrangler secret put STRIPE_WEBHOOK_SECRET
bun run deploy --var PUBLIC_ORIGIN:https://billing-consumer.your-subdomain.workers.dev
```

The first deploy makes the D1 database. Use the address your Worker really has as `PUBLIC_ORIGIN`: the application answers only there. Then create an event destination for `/billing/webhook` as the billing README's [Webhooks](../../../packages/billing/README.md#webhooks) section shows, and put its signing secret in `STRIPE_WEBHOOK_SECRET`.

`bun run check` type-checks the application, pages included.
