import { MemoryStorage } from '@lostgradient/storage';

import { OAuthStore } from '../oauth-store.ts';
import { hostedOAuth } from './issuer.ts';
import {
  ClientMetadataDocumentFetchError,
  safeFetchPublicHttpsUrl,
} from './safe-public-https-fetch.ts';

// Unlike `workerd-fixture.ts`, this Worker injects no `fetchImpl`: the metadata document is
// fetched with the runtime's own `fetch`, which the test's outbound service answers.
const lookupImpl = async () => [{ address: '93.184.216.34', family: 4 }];

const issuer = hostedOAuth({
  issuer: 'https://issuer.test',
  resource: 'https://issuer.test/protected',
  scopes: ['read'],
  startingScopes: ['read'],
  scopeDescriptions: { read: 'Read access' },
  store: new OAuthStore(new MemoryStorage()),
  clientMetadataDocumentFetch: { lookupImpl },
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
        const response = await safeFetchPublicHttpsUrl(url.searchParams.get('url')!, {
          lookupImpl,
        });
        return Response.json({ status: response.status, body: await response.text() });
      } catch (error) {
        return Response.json({
          reason: error instanceof ClientMetadataDocumentFetchError ? error.reason : String(error),
        });
      }
    }
    return issuer.handle(request);
  },
};
