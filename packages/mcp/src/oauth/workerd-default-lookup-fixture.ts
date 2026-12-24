import { MemoryStorage } from '@lostgradient/storage';

import { OAuthStore } from '../oauth-store.ts';
import { hostedOAuth } from './issuer.ts';
import {
  ClientMetadataDocumentFetchError,
  safeFetchPublicHttpsUrl,
} from './safe-public-https-fetch.ts';

// This Worker passes no `lookupImpl` and no `fetchImpl` anywhere: the default lookup and the
// runtime's own `fetch` are what the test's outbound service answers.
const issuer = hostedOAuth({
  issuer: 'https://issuer.test',
  resource: 'https://issuer.test/protected',
  scopes: ['read'],
  startingScopes: ['read'],
  scopeDescriptions: { read: 'Read access' },
  store: new OAuthStore(new MemoryStorage()),
  identity: {
    session: async () => ({
      subject: 'workerd-user',
      tenant: 'workerd-tenant',
      binding: 'session',
      stillSignedIn: async () => true,
    }),
    signIn: async () => new Response(null, { status: 401 }),
    principalForGrant: async () => ({ delegableScopes: ['read'] }),
  },
});

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/safe-fetch') {
      try {
        const response = await safeFetchPublicHttpsUrl(url.searchParams.get('url')!);
        return Response.json({ status: response.status });
      } catch (error) {
        return Response.json({
          reason: error instanceof ClientMetadataDocumentFetchError ? error.reason : String(error),
        });
      }
    }
    return issuer.handle(request);
  },
};
