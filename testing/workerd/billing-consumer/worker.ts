import { createBilling } from '@lostgradient/billing';
import { D1Storage, migrate, type D1Database } from '@lostgradient/storage-d1';
import {
  createApplication,
  fetchAssetSource,
  type AssetFetcher,
  type BackgroundContext,
} from '@lostgradient/velveteen/server';

import { signedIn } from './accounts.ts';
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

// A form on these pages may only lead back here, or on to Stripe.
const POLICY = "form-action 'self' https://checkout.stripe.com https://billing.stripe.com";

async function start(env: Environment) {
  await migrate(env.DB);
  const billing = createBilling({
    catalog,
    storage: new D1Storage(env.DB),
    origin: env.PUBLIC_ORIGIN,
    stripe: { secretKey: env.STRIPE_SECRET_KEY, webhookSecret: env.STRIPE_WEBHOOK_SECRET },
    account: (request) => {
      const cookie = /(?:^|; )account=([^;]*)/.exec(request.headers.get('cookie') ?? '');
      return { id: signedIn(cookie?.[1]).id, canManage: true };
    },
    // What goes wrong is read in the Worker's log.
    onError: (error) => console.error(error.code, error.accountId, error.message),
  });
  return createApplication({
    publicOrigin: env.PUBLIC_ORIGIN,
    generation: { directory: '', manifest },
    registry,
    assets: fetchAssetSource(env.ASSETS),
    mounts: { '/billing': billing },
    hooks: {
      handle: ({ event, resolve }) => {
        event.setHeaders({ 'content-security-policy': POLICY });
        event.locals.account = signedIn(event.cookies.get('account'));
        event.locals.billing = billing;
        return resolve(event);
      },
    },
  });
}

let application: ReturnType<typeof start> | undefined;

export default {
  async fetch(request: Request, env: Environment, context: BackgroundContext): Promise<Response> {
    application ??= start(env);
    const running = await application;
    return running.fetch(request, context);
  },
};
