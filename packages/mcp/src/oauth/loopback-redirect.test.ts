import { MemoryStorage } from '@lostgradient/storage';
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { OAuthStore } from '../oauth-store.ts';
import { hostedOAuth } from './issuer.ts';

const origin = 'https://issuer.test';
const resource = `${origin}/mcp`;
const verifier = 'a'.repeat(43);
const registered = [
  'http://localhost/callback',
  'http://127.0.0.1/callback',
  'http://[::1]/callback',
  'https://client.test/callback',
];

async function setup() {
  const storage = new MemoryStorage();
  const issuer = hostedOAuth({
    issuer: origin,
    resource,
    scopes: ['read'],
    startingScopes: ['read'],
    scopeDescriptions: { read: 'Read' },
    store: new OAuthStore(storage),
    identity: {
      session: async () => ({
        subject: 'subject',
        tenant: 'tenant',
        binding: 'session',
        stillSignedIn: async () => true,
      }),
      signIn: async () => new Response(null, { status: 401 }),
      principalForGrant: async () => ({ delegableScopes: ['read'] }),
    },
  });
  const request = (path: string, init?: RequestInit) =>
    issuer.handle(new Request(`${origin}${path}`, init));
  const registration = await request('/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      application_type: 'native',
      redirect_uris: registered,
      token_endpoint_auth_method: 'none',
    }),
  });
  const client = (await registration.json()) as { client_id: string };
  const authorize = (redirect: string) =>
    request(
      `/oauth/authorize?${new URLSearchParams({
        client_id: client.client_id,
        redirect_uri: redirect,
        response_type: 'code',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
        resource,
      })}`,
    );
  const approve = async (redirect: string) => {
    const page = await authorize(redirect);
    const html = await page.text();
    const response = await request('/oauth/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        transaction: /name="transaction" value="([^"]+)"/.exec(html)![1]!,
        csrf: /name="csrf" value="([^"]+)"/.exec(html)![1]!,
        client_id: client.client_id,
        decision: 'approve',
      }),
    });
    return response.headers.get('location')!;
  };
  const exchange = (location: string, redirect: string) =>
    request('/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: client.client_id,
        code: new URL(location).searchParams.get('code')!,
        redirect_uri: redirect,
        code_verifier: verifier,
        resource,
      }),
    });
  return { authorize, approve, exchange };
}

describe('loopback redirect URIs (RFC 8252 section 7.3)', () => {
  for (const requested of [
    'http://localhost:59375/callback',
    'http://127.0.0.1:59375/callback',
    'http://[::1]:59375/callback',
  ]) {
    test(`redirects to exactly ${requested} and exchanges the code with it`, async () => {
      const { approve, exchange } = await setup();
      const location = await approve(requested);
      expect(location.startsWith(`${requested}?`)).toBe(true);
      const token = await exchange(location, requested);
      expect(token.status).toBe(200);
    });
  }

  test('refuses a token exchange that presents a different port than the authorization', async () => {
    const { approve, exchange } = await setup();
    const location = await approve('http://localhost:59375/callback');
    const otherPort = await exchange(location, 'http://localhost:59376/callback');
    expect(otherPort.status).toBe(400);
    const noPort = await exchange(location, 'http://localhost/callback');
    expect(noPort.status).toBe(400);
  });

  for (const requested of [
    'http://localhost:59375/other',
    'http://localhost:59375/callback?extra=1',
    'http://localhost.evil.test:59375/callback',
    'https://localhost:59375/callback',
    'https://client.test:8443/callback',
    'http://client.test:8443/callback',
    'http://user:secret@localhost:59375/callback',
  ]) {
    test(`refuses ${requested}`, async () => {
      const { authorize } = await setup();
      const response = await authorize(requested);
      expect(response.status).toBe(400);
    });
  }

  test('refuses a loopback host that was not registered', async () => {
    const storage = new MemoryStorage();
    const issuer = hostedOAuth({
      issuer: origin,
      resource,
      scopes: ['read'],
      startingScopes: ['read'],
      scopeDescriptions: { read: 'Read' },
      store: new OAuthStore(storage),
      identity: {
        session: async () => ({
          subject: 'subject',
          tenant: 'tenant',
          binding: 'session',
          stillSignedIn: async () => true,
        }),
        signIn: async () => new Response(null, { status: 401 }),
        principalForGrant: async () => ({ delegableScopes: ['read'] }),
      },
    });
    const registration = await issuer.handle(
      new Request(`${origin}/oauth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          redirect_uris: ['http://localhost/callback'],
          token_endpoint_auth_method: 'none',
        }),
      }),
    );
    const client = (await registration.json()) as { client_id: string };
    const response = await issuer.handle(
      new Request(
        `${origin}/oauth/authorize?${new URLSearchParams({
          client_id: client.client_id,
          redirect_uri: 'http://127.0.0.1:59375/callback',
          response_type: 'code',
          code_challenge: createHash('sha256').update(verifier).digest('base64url'),
          code_challenge_method: 'S256',
          resource,
        })}`,
      ),
    );
    expect(response.status).toBe(400);
  });
});
