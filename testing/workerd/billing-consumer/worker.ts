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
