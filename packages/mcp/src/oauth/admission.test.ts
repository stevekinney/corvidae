import { MemoryStorage } from '@lostgradient/storage';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { createMemoryAdmissionStore, createProtectedHttpHandler } from '../http.ts';
import { OAuthStore } from '../oauth-store.ts';
import { createOAuthAdmission } from './admission.ts';
import { hostedOAuth } from './issuer.ts';

const origin = 'https://issuer.test';
function fixture() {
  const storage = new MemoryStorage();
  const store = createMemoryAdmissionStore();
  const small = { maximumRequests: 1, windowMilliseconds: 60_000 };
  const admission = createOAuthAdmission({
    store,
    namespace: 'oauth',
    onStoreFailure: () => {},
    clientKey: (request) => request.headers.get('test-peer') ?? 'peer',
    categories: {
      authorize: small,
      register: small,
      tokenNetwork: { ...small, maximumRequests: 20 },
      tokenClient: small,
      revoke: small,
    },
  });
  const issuer = hostedOAuth({
    issuer: origin,
    resource: `${origin}/mcp`,
    scopes: ['read'],
    startingScopes: ['read'],
    scopeDescriptions: { read: 'Read' },
    store: new OAuthStore(storage),
    admission,
    identity: {
      session: async () => null,
      signIn: async () => new Response(null, { status: 401 }),
      principalForGrant: async () => ({ delegableScopes: ['read'] }),
    },
  });
  const request = (path: string, fields?: string, peer = 'peer') =>
    issuer.handle(
      new Request(`${origin}${path}`, {
        method: fields === undefined ? 'GET' : 'POST',
        headers: { 'test-peer': peer, 'content-type': 'application/x-www-form-urlencoded' },
        ...(fields === undefined ? {} : { body: fields }),
      }),
    );
  return { request, storage };
}

test('issuer categories run before endpoint parsing and share authorize GET/POST limits', async () => {
  const value = fixture();
  try {
    const first = await value.request('/oauth/register', 'malformed');
    expect(first.status).toBe(400);
    const second = await value.request('/oauth/register', 'malformed');
    expect(second.status).toBe(429);
    expect(second.headers.get('retry-after')).toBe('60');
    await value.request('/oauth/authorize');
    const consent = await value.request('/oauth/authorize', 'malformed');
    expect(consent.status).toBe(429);
    const revoke = await value.request('/oauth/revoke', 'malformed');
    expect(revoke.status).toBe(401);
    const repeated = await value.request('/oauth/revoke', 'malformed');
    expect(repeated.status).toBe(429);
    const discovery = await value.request('/.well-known/oauth-authorization-server');
    expect(discovery.status).toBe(200);
  } finally {
    value.storage[Symbol.dispose]();
  }
});

test('token client budget is shared across peers and duplicate forms never select a client', async () => {
  const value = fixture();
  try {
    const duplicate = await value.request('/oauth/token', 'client_id=one&client_id=two');
    expect(duplicate.status).toBe(400);
    const first = await value.request('/oauth/token', 'client_id=one', 'first-peer');
    expect(first.status).toBe(401);
    const second = await value.request('/oauth/token', 'client_id=one', 'second-peer');
    expect(second.status).toBe(429);
    const other = await value.request('/oauth/token', 'client_id=two', 'second-peer');
    expect(other.status).toBe(401);
  } finally {
    value.storage[Symbol.dispose]();
  }
});

test('token revocation publishes the durable grant identity and closes its live stream', async () => {
  using storage = new MemoryStorage();
  const store = new OAuthStore(storage);
  const verifier = 'a'.repeat(43);
  const consent = {
    issuer: origin,
    tenant: 'tenant',
    resource: `${origin}/mcp`,
    scopes: ['read'],
    state: '',
    client: 'client',
    redirect: 'https://client.test/callback',
    csrf: 'csrf',
    binding: 'binding',
    subject: 'subject',
    challenge: createHash('sha256').update(verifier).digest('base64url'),
    expiresAt: Date.now() + 60_000,
  };
  await store.registerClient({
    issuer: origin,
    clientId: 'client',
    name: 'Client',
    redirectUris: [consent.redirect],
    grantTypes: ['authorization_code'],
    authentication: 'none',
    secretHash: null,
    secretExpiresAt: null,
  });
  await store.createConsent('consent', consent);
  expect(
    await store.approveConsent(
      'consent',
      { issuer: origin, client: 'client', csrf: 'csrf', binding: 'binding', subject: 'subject' },
      {
        grantId: 'grant',
        code: 'code',
        tenant: 'tenant',
        subject: 'subject',
        resource: consent.resource,
        scopes: ['read'],
      },
    ),
  ).toBe(true);
  expect(await store.activateGrant('grant')).toBe(true);
  expect(
    await store.exchange({
      issuer: origin,
      code: 'code',
      client: 'client',
      redirect: consent.redirect,
      resource: consent.resource,
      verifier,
      access: 'access',
      refresh: 'refresh',
      accessExpiresAt: Date.now() + 60_000,
      refreshExpiresAt: Date.now() + 60_000,
    }),
  ).toBe(true);
  let listener: (() => void) | undefined;
  let cancelled = false;
  const notified: string[] = [];
  const issuer = hostedOAuth({
    issuer: origin,
    resource: consent.resource,
    scopes: ['read'],
    startingScopes: ['read'],
    scopeDescriptions: { read: 'Read' },
    store,
    identity: {
      session: async () => null,
      signIn: async () => new Response(),
      principalForGrant: async () => ({ delegableScopes: ['read'] }),
    },
    notifyGrantRevoked: async (identifier) => {
      expect(await store.getAccess('access')).toBeNull();
      notified.push(identifier);
      listener?.();
    },
  });
  const handler = createProtectedHttpHandler({
    origin,
    issuer: origin,
    resourcePath: '/mcp',
    scopes: ['read'],
    verifyAccessToken: issuer.verifyAccessToken,
    resolvePrincipal: async () => ({ delegableScopes: ['read'] }),
    subscribeGrantRevocation: (_identifier, callback) => {
      listener = callback;
      return () => {
        listener = undefined;
      };
    },
    dispatch: () =>
      new Response(
        new ReadableStream({
          cancel() {
            cancelled = true;
          },
        }),
      ),
  });
  const stream = await handler(
    new Request(consent.resource, { headers: { authorization: 'Bearer access' } }),
  );
  const revoke = await issuer.handle(
    new Request(`${origin}/oauth/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: 'client', token: 'refresh' }),
    }),
  );
  expect(revoke.status).toBe(200);
  expect(notified).toEqual(['grant']);
  expect(await stream.text()).toBe('');
  expect(cancelled).toBe(true);
  expect(listener).toBeUndefined();
});
