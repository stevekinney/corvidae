import { hostedOAuth, OAuthStore } from '@lostgradient/mcp/oauth';
import { D1Storage, migrate, type D1Database } from '@lostgradient/storage-d1';
import { createBrowserSignIn, github } from './browser-sign-in.ts';

type Environment = { DB: D1Database };

const origin = 'https://app.test';
const workspaceId = 'workspace';
const resource = `${origin}/mcp`;
const principal = async () => ({ delegableScopes: ['read', 'write'] });

export default {
  async fetch(request: Request, environment: Environment): Promise<Response> {
    await migrate(environment.DB);
    const storage = new D1Storage(environment.DB);
    const store = new OAuthStore(storage);
    const browser = createBrowserSignIn({
      publicOrigin: origin,
      storage,
      workspaceId,
      cookieName: 'session',
      provider: github({ clientId: 'github-client', clientSecret: 'github-secret' }),
      resolveAccount: async ({ issuer, subject }) =>
        issuer === 'https://github.com' && subject === '4242' ? 'person' : null,
      resolveMembership: async ({ workspaceId: requested }) =>
        requested === workspaceId ? { workspaceId } : null,
    });
    const issuer = hostedOAuth({
      issuer: origin,
      resource,
      scopes: ['read', 'write'],
      startingScopes: ['read'],
      scopeDescriptions: { read: 'Read assets', write: 'Rename assets' },
      store,
      identity: browser.oauthIdentity(store, principal),
    });

    // Miniflare dispatches to a local origin, so present the public one the issuer registered.
    const url = new URL(request.url);
    request = new Request(`${origin}${url.pathname}${url.search}`, request);
    if (url.pathname === '/records') {
      let total = 0;
      for await (const ignored of storage.scan(url.searchParams.get('prefix') ?? '')) {
        void ignored;
        total++;
      }
      return Response.json({ total });
    }
    if (url.pathname.startsWith('/auth/')) return browser.fetch(request);
    return issuer.handle(request);
  },
};
