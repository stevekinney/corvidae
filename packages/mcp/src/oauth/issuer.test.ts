import { MemoryStorage } from '@lostgradient/storage';
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { OAuthStore } from '../oauth-store.ts';
import { hostedOAuth } from './issuer.ts';

/** The second look of a session that is still signed in. */
const stillSignedIn = async () => true;

describe('hosted OAuth issuer', () => {
  test('configures a hosted profile with the catalog resource and scopes', async () => {
    using storage = new MemoryStorage();
    const store = new OAuthStore(storage);
    let assertions = 0;
    let subscribed = '';
    const profile = hostedOAuth({
      stores: store,
      defaultScopes: ['read'],
      scopeDescriptions: { read: 'Read' },
      subscribeGrantRevocation: (grantId) => {
        subscribed = grantId;
        return () => {};
      },
      identity: {
        assertStore: (actual) => {
          expect(actual).toBe(store);
          assertions++;
        },
        session: async () => null,
        signIn: async () => new Response(null, { status: 401 }),
        principalForGrant: async () => ({ delegableScopes: ['read'] }),
      },
    });
    const issuer = profile.configure({
      origin: 'https://issuer.test',
      resourcePath: '/app/api/mcp',
      scopes: ['read'],
    });
    const response = await issuer.handle(
      new Request('https://issuer.test/.well-known/oauth-authorization-server'),
    );
    expect(await response.json().then((result) => result.issuer)).toBe('https://issuer.test');
    expect(assertions).toBe(1);
    issuer.subscribeGrantRevocation?.('grant', () => {});
    expect(subscribed).toBe('grant');
    expect(() =>
      profile.configure({ origin: 'https://issuer.test', resourcePath: '/mcp', scopes: ['write'] }),
    ).toThrow();
  });
  test('registers, discovers, authorizes, exchanges, refreshes and revokes', async () => {
    using storage = new MemoryStorage();
    const issuer = hostedOAuth({
      issuer: 'https://issuer.test',
      resource: 'https://issuer.test/mcp',
      scopes: ['read', 'write'],
      startingScopes: ['read', 'write'],
      scopeDescriptions: { read: 'Read', write: 'Write' },
      store: new OAuthStore(storage),
      identity: {
        session: async () => ({
          subject: 'subject',
          tenant: 'tenant',
          binding: 'session',
          stillSignedIn,
        }),
        signIn: async () => new Response(null, { status: 401 }),
        principalForGrant: async () => ({ delegableScopes: ['read'] }),
      },
    });
    const request = (path: string, init?: RequestInit) =>
      issuer.handle(new Request(`https://issuer.test${path}`, init));
    const metadataResponse = await request('/.well-known/oauth-authorization-server');
    const metadata = await metadataResponse.json();
    expect(metadata.token_endpoint_auth_methods_supported).toEqual(['client_secret_post', 'none']);
    const registration = await request('/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Client',
        redirect_uris: ['https://client.test/callback'],
        token_endpoint_auth_method: 'none',
      }),
    });
    expect(registration.status).toBe(201);
    const client = await registration.json();
    const verifier = 'a'.repeat(43);
    const parameters = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: 'https://client.test/callback',
      response_type: 'code',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      resource: 'https://issuer.test/mcp',
      state: 'state',
    });
    const page = await request(`/oauth/authorize?${parameters}`);
    expect(page.status).toBe(200);
    const html = await page.text();
    const transaction = /name="transaction" value="([^"]+)"/.exec(html)?.[1];
    const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1];
    expect(transaction).toBeTruthy();
    expect(csrf).toBeTruthy();
    const approval = await request('/oauth/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        transaction: transaction!,
        csrf: csrf!,
        client_id: client.client_id,
        decision: 'approve',
      }),
    });
    expect(approval.status).toBe(302);
    const redirect = new URL(approval.headers.get('location')!);
    expect(redirect.searchParams.get('iss')).toBe('https://issuer.test');
    expect(redirect.searchParams.get('code')).toBeTruthy();
    const grants = [];
    for await (const [, value] of storage.scan('oauth:grant:'))
      grants.push(JSON.parse(new TextDecoder().decode(value)));
    expect(grants).toHaveLength(1);
    expect(grants[0].grantId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await issuer.listConnectedApps({ subject: 'subject', tenant: 'tenant' })).toEqual([
      expect.objectContaining({
        grantId: grants[0].grantId,
        clientName: 'Client',
        clientId: client.client_id,
        resource: 'https://issuer.test/mcp',
        approvedAt: expect.any(Number),
        permissions: [{ scope: 'read', description: 'Read', available: true }],
      }),
    ]);
    expect(await issuer.listConnectedApps({ subject: 'other', tenant: 'tenant' })).toEqual([]);
    expect(
      await issuer.revokeConnectedApp({ subject: 'other', tenant: 'tenant' }, grants[0].grantId),
    ).toBe(false);
    for await (const [key, bytes] of storage.scan('oauth:grant:')) {
      const oldGrant = JSON.parse(new TextDecoder().decode(bytes));
      delete oldGrant.approvedAt;
      await storage.put(key, new TextEncoder().encode(JSON.stringify(oldGrant)));
    }
    const oldInventory = await issuer.listConnectedApps({ subject: 'subject', tenant: 'tenant' });
    expect(oldInventory[0]?.approvedAt).toBeNull();
    const token = await request('/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: client.client_id,
        code: redirect.searchParams.get('code')!,
        redirect_uri: 'https://client.test/callback',
        code_verifier: verifier,
        resource: 'https://issuer.test/mcp',
      }),
    });
    expect(token.status).toBe(200);
    const credentials = await token.json();
    expect(credentials.scope).toBe('read');
    expect(credentials).not.toHaveProperty('grantId');
    expect(credentials).not.toHaveProperty('tenant');
    expect(credentials).not.toHaveProperty('clientId');
    const verified = await issuer.verifyAccessToken(credentials.access_token);
    expect(verified).toEqual(expect.objectContaining({ subject: 'subject', scopes: ['read'] }));
    const otherIssuer = hostedOAuth({
      issuer: 'https://other.test',
      resource: 'https://issuer.test/mcp',
      scopes: ['read', 'write'],
      startingScopes: ['read'],
      scopeDescriptions: { read: 'Read', write: 'Write' },
      store: new OAuthStore(storage),
      identity: {
        session: async () => ({
          subject: 'subject',
          tenant: 'tenant',
          binding: 'session',
          stillSignedIn,
        }),
        signIn: async () => new Response(null, { status: 401 }),
        principalForGrant: async () => ({ delegableScopes: ['read'] }),
      },
    });
    expect(await otherIssuer.verifyAccessToken(credentials.access_token)).toBeNull();
    const refreshRequest = () =>
      request('/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          client_id: client.client_id,
          refresh_token: credentials.refresh_token,
          resource: 'https://issuer.test/mcp',
        }),
      });
    const clock = spyOn(Date, 'now').mockReturnValue(verified!.expiresAt + 1);
    try {
      expect(await issuer.verifyAccessToken(credentials.access_token)).toBeNull();
      const refreshed = await refreshRequest();
      expect(refreshed.status).toBe(200);
      const next = await refreshed.json();
      expect(await issuer.verifyAccessToken(next.access_token)).not.toBeNull();
      const replay = await refreshRequest();
      expect(replay.status).toBe(400);
      expect(await issuer.verifyAccessToken(next.access_token)).toBeNull();
    } finally {
      clock.mockRestore();
    }
  });

  test('consent failures and an approve/deny race never create partial grants', async () => {
    using storage = new MemoryStorage();
    let session = {
      subject: 'subject',
      tenant: 'tenant',
      binding: 'synthetic-backend-secret',
      stillSignedIn,
    };
    let allowed = true;
    const issuer = hostedOAuth({
      issuer: 'https://issuer.test',
      resource: 'https://issuer.test/mcp',
      scopes: ['read'],
      startingScopes: ['read'],
      scopeDescriptions: { read: 'Read' },
      store: new OAuthStore(storage),
      identity: {
        session: async () => session,
        signIn: async () => new Response(null, { status: 401 }),
        principalForGrant: async () => (allowed ? { delegableScopes: ['read'] } : null),
      },
    });
    const request = (path: string, init?: RequestInit) =>
      issuer.handle(new Request(`https://issuer.test${path}`, init));
    const registration = await request('/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: '<script>marker</script>',
        redirect_uris: ['https://client.test/callback'],
        token_endpoint_auth_method: 'none',
      }),
    });
    const client = await registration.json();
    const verifier = 'synthetic-verifier-value'.repeat(2);
    const parameters = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: 'https://client.test/callback',
      response_type: 'code',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      resource: 'https://issuer.test/mcp',
    });
    const page = await request(`/oauth/authorize?${parameters}`, {
      headers: {
        authorization: 'Bearer synthetic-bearer-value',
        cookie: 'session=synthetic-cookie-value',
      },
    });
    const html = await page.text();
    expect(html).toContain('&lt;script&gt;marker&lt;/script&gt;');
    expect(html).not.toContain('<script>marker</script>');
    for (const secret of [
      'synthetic-bearer-value',
      'synthetic-cookie-value',
      verifier,
      'synthetic-backend-secret',
    ])
      expect(html).not.toContain(secret);
    const transaction = /name="transaction" value="([^"]+)"/.exec(html)![1]!;
    const csrf = /name="csrf" value="([^"]+)"/.exec(html)![1]!;
    const submit = (decision: string, submittedCsrf = csrf) =>
      request('/oauth/authorize', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          transaction,
          csrf: submittedCsrf,
          client_id: client.client_id,
          decision,
        }),
      });
    // Without a second look there is no approval, and the consent form is still good afterwards.
    session = { ...session, stillSignedIn: undefined as never };
    const noSecondLook = await submit('approve');
    expect(noSecondLook.status).not.toBe(302);
    expect(await storedValues(storage, 'oauth:grant:')).toHaveLength(0);
    expect(await storedValues(storage, 'oauth:code:')).toHaveLength(0);
    session = { ...session, stillSignedIn };
    const csrfFailure = await submit('approve', 'wrong');
    expect(csrfFailure.status).toBe(400);
    session = { ...session, binding: 'other' };
    const bindingFailure = await submit('approve');
    expect(bindingFailure.status).toBe(400);
    session = { ...session, binding: 'synthetic-backend-secret' };
    allowed = false;
    const authorityFailure = await submit('approve');
    expect(authorityFailure.status).toBe(403);
    const count = async (prefix: string) => {
      let total = 0;
      for await (const _ of storage.scan(prefix)) total++;
      return total;
    };
    expect(await count('oauth:grant:')).toBe(0);
    expect(await count('oauth:code:')).toBe(0);
    allowed = true;
    const results = await Promise.all([submit('approve'), submit('deny')]);
    expect(results.filter((response) => response.status === 302)).toHaveLength(1);
    const accepted = results[0].status === 302;
    expect(await count('oauth:grant:')).toBe(accepted ? 1 : 0);
    expect(await count('oauth:code:')).toBe(accepted ? 1 : 0);
    const deniedPage = await request(`/oauth/authorize?${parameters}`);
    const deniedHtml = await deniedPage.text();
    const deniedTransaction = /name="transaction" value="([^"]+)"/.exec(deniedHtml)![1]!;
    const deniedCsrf = /name="csrf" value="([^"]+)"/.exec(deniedHtml)![1]!;
    const denied = await request('/oauth/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        transaction: deniedTransaction,
        csrf: deniedCsrf,
        client_id: client.client_id,
        decision: 'deny',
      }),
    });
    expect(denied.status).toBe(302);
    expect(await count('oauth:grant:')).toBe(accepted ? 1 : 0);
    expect(await count('oauth:code:')).toBe(accepted ? 1 : 0);
  });

  test('auth methods match discovery and failures do not disclose private inputs', async () => {
    using storage = new MemoryStorage();
    const secrets = [
      'synthetic-bearer-value',
      'synthetic-cookie-value',
      'synthetic-verifier-value',
      'synthetic-backend-secret',
    ];
    const issuer = hostedOAuth({
      issuer: 'https://issuer.test',
      resource: 'https://issuer.test/mcp',
      scopes: ['read'],
      startingScopes: ['read'],
      scopeDescriptions: { read: 'Read' },
      store: new OAuthStore(storage),
      identity: {
        session: async () => {
          throw new Error(secrets[3]);
        },
        signIn: async () => new Response(null, { status: 401 }),
        principalForGrant: async () => null,
      },
    });
    const request = (path: string, init?: RequestInit) =>
      issuer.handle(new Request(`https://issuer.test${path}`, init));
    const register = (method: 'none' | 'client_secret_post') =>
      request('/oauth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          redirect_uris: ['https://client.test/callback'],
          token_endpoint_auth_method: method,
        }),
      });
    const publicRegistration = await register('none');
    const confidentialRegistration = await register('client_secret_post');
    const publicClient = await publicRegistration.json();
    const confidential = await confidentialRegistration.json();
    const token = (clientId: string, secret?: string) =>
      request('/oauth/token', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          authorization: `Bearer ${secrets[0]}`,
          cookie: `session=${secrets[1]}`,
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: clientId,
          code: 'missing',
          code_verifier: secrets[2]!,
          resource: 'https://issuer.test/mcp',
          ...(secret ? { client_secret: secret } : {}),
        }),
      });
    const publicResult = await token(publicClient.client_id);
    const confidentialResult = await token(confidential.client_id, confidential.client_secret);
    const wrongSecretResult = await token(confidential.client_id, 'wrong');
    expect(publicResult.status).toBe(400);
    expect(confidentialResult.status).toBe(400);
    expect(wrongSecretResult.status).toBe(401);
    expect(confidential.client_secret_expires_at).toBeGreaterThan(Math.floor(Date.now() / 1000));
    const clock = spyOn(Date, 'now').mockReturnValue(confidential.client_secret_expires_at * 1000);
    try {
      const expiredSecret = await token(confidential.client_id, confidential.client_secret);
      expect(expiredSecret.status).toBe(401);
    } finally {
      clock.mockRestore();
    }
    const verifier = 'a'.repeat(43);
    const query = new URLSearchParams({
      client_id: publicClient.client_id,
      redirect_uri: 'https://client.test/callback',
      response_type: 'code',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      resource: 'https://issuer.test/mcp',
    });
    const logs: unknown[][] = [];
    const log = spyOn(console, 'log').mockImplementation((...values) => {
      logs.push(values);
    });
    const warn = spyOn(console, 'warn').mockImplementation((...values) => {
      logs.push(values);
    });
    const error = spyOn(console, 'error').mockImplementation((...values) => {
      logs.push(values);
    });
    try {
      const failure = await request(`/oauth/authorize?${query}`, {
        headers: { authorization: `Bearer ${secrets[0]}`, cookie: `session=${secrets[1]}` },
      });
      const tokenFailure = await token(publicClient.client_id);
      const output = `${await failure.text()} ${await tokenFailure.text()} ${JSON.stringify(logs)}`;
      expect(failure.status).toBe(500);
      for (const secret of secrets) expect(output).not.toContain(secret);
    } finally {
      log.mockRestore();
      warn.mockRestore();
      error.mockRestore();
    }
  });

  test('rejects incorrect redirects, PKCE and resource before creating consent', async () => {
    using storage = new MemoryStorage();
    const issuer = hostedOAuth({
      issuer: 'https://issuer.test',
      resource: 'https://issuer.test/mcp',
      scopes: ['read'],
      startingScopes: ['read'],
      scopeDescriptions: { read: 'Read' },
      store: new OAuthStore(storage),
      identity: {
        session: async () => ({
          subject: 'subject',
          tenant: 'tenant',
          binding: 'session',
          stillSignedIn,
        }),
        signIn: async () => new Response(null, { status: 401 }),
        principalForGrant: async () => ({ delegableScopes: ['read'] }),
      },
    });
    const registration = await issuer.handle(
      new Request('https://issuer.test/oauth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          redirect_uris: ['https://client.test/callback'],
          token_endpoint_auth_method: 'none',
        }),
      }),
    );
    const client = await registration.json();
    const valid = {
      client_id: client.client_id,
      redirect_uri: 'https://client.test/callback',
      response_type: 'code',
      code_challenge: createHash('sha256').update('a'.repeat(43)).digest('base64url'),
      code_challenge_method: 'S256',
      resource: 'https://issuer.test/mcp',
    };
    for (const change of [
      { redirect_uri: 'https://client.test/callback/' },
      { code_challenge_method: 'plain' },
      { resource: 'https://other.test/mcp' },
    ]) {
      const result = await issuer.handle(
        new Request(
          `https://issuer.test/oauth/authorize?${new URLSearchParams({ ...valid, ...change })}`,
        ),
      );
      expect(result.status).toBe(400);
    }
    let count = 0;
    for await (const _ of storage.scan('oauth:consent:')) count++;
    expect(count).toBe(0);
  });

  test('snapshots identity callbacks before an authorization request awaits', async () => {
    using storage = new MemoryStorage();
    let started!: () => void;
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      started = resolve;
    });
    const resumed = new Promise<void>((resolve) => {
      release = resolve;
    });
    const identity = {
      scopes: ['read'],
      session: async () => {
        started();
        await resumed;
        return { subject: 'subject', tenant: 'tenant', binding: 'session', stillSignedIn };
      },
      signIn: async () => new Response(null, { status: 401 }),
      async principalForGrant() {
        return { delegableScopes: this.scopes };
      },
    };
    const issuer = hostedOAuth({
      issuer: 'https://issuer.test',
      resource: 'https://issuer.test/mcp',
      scopes: ['read', 'write'],
      startingScopes: ['read'],
      scopeDescriptions: { read: 'Read', write: 'Write' },
      store: new OAuthStore(storage),
      identity,
    });
    const registration = await issuer.handle(
      new Request('https://issuer.test/oauth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          redirect_uris: ['https://client.test/callback'],
          token_endpoint_auth_method: 'none',
        }),
      }),
    );
    const client = await registration.json();
    const query = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: 'https://client.test/callback',
      response_type: 'code',
      code_challenge: createHash('sha256').update('a'.repeat(43)).digest('base64url'),
      code_challenge_method: 'S256',
      resource: 'https://issuer.test/mcp',
      scope: 'write',
    });
    const response = issuer.handle(new Request(`https://issuer.test/oauth/authorize?${query}`));
    await waiting;
    identity.principalForGrant = async () => ({ delegableScopes: ['write'] });
    release();
    const result = await response;
    expect(result.status).toBe(400);
  });

  test('captures the session identity before awaiting current authority', async () => {
    using storage = new MemoryStorage();
    let started!: () => void;
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      started = resolve;
    });
    const resumed = new Promise<void>((resolve) => {
      release = resolve;
    });
    const session = {
      subject: 'original-subject',
      tenant: 'tenant',
      binding: 'session',
      stillSignedIn,
    };
    const issuer = hostedOAuth({
      issuer: 'https://issuer.test',
      resource: 'https://issuer.test/mcp',
      scopes: ['read'],
      startingScopes: ['read'],
      scopeDescriptions: { read: 'Read' },
      store: new OAuthStore(storage),
      identity: {
        session: async () => session,
        signIn: async () => new Response(null, { status: 401 }),
        principalForGrant: async () => {
          started();
          await resumed;
          return { delegableScopes: ['read'] };
        },
      },
    });
    const registration = await issuer.handle(
      new Request('https://issuer.test/oauth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          redirect_uris: ['https://client.test/callback'],
          token_endpoint_auth_method: 'none',
        }),
      }),
    );
    const client = await registration.json();
    const query = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: 'https://client.test/callback',
      response_type: 'code',
      code_challenge: createHash('sha256').update('a'.repeat(43)).digest('base64url'),
      code_challenge_method: 'S256',
      resource: 'https://issuer.test/mcp',
    });
    const response = issuer.handle(new Request(`https://issuer.test/oauth/authorize?${query}`));
    await waiting;
    session.subject = 'changed-subject';
    release();
    const result = await response;
    const html = await result.text();
    expect(html).toContain('original-subject');
    expect(html).not.toContain('changed-subject');
  });

  test('consent allows and names only the selected registered callback origin', async () => {
    using storage = new MemoryStorage();
    const origin = 'https://issuer.test';
    const resource = `${origin}/mcp`;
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
          stillSignedIn,
        }),
        signIn: async () => new Response(null, { status: 401 }),
        principalForGrant: async () => ({ delegableScopes: ['read'] }),
      },
    });
    // The client picks its own name, so the page also has to say where the approval goes.
    const destinations = [
      ['https://client.test/oauth/callback?app=one', '<strong>client.test</strong>'],
      ['https://attacker.test:8443/claude.ai/callback', '<strong>attacker.test:8443</strong>'],
      // A Cyrillic letter that looks like the Latin one is shown encoded.
      ['https://cl\u0430ude.test/callback', '<strong>xn--clude-5ve.test</strong>'],
      [
        'http://127.0.0.1:46213/callback',
        'an app on this computer at <strong>127.0.0.1:46213</strong>',
      ],
    ] as const;
    const registration = await issuer.handle(
      new Request(`${origin}/oauth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Claude',
          application_type: 'native',
          redirect_uris: destinations.map(([callback]) => callback),
          token_endpoint_auth_method: 'none',
        }),
      }),
    );
    expect(registration.status).toBe(201);
    const client = await registration.json();
    const authorize = (redirect: string) => {
      const query = new URLSearchParams({
        client_id: client.client_id,
        redirect_uri: redirect,
        response_type: 'code',
        code_challenge: createHash('sha256').update('a'.repeat(43)).digest('base64url'),
        code_challenge_method: 'S256',
        resource,
      });
      return issuer.handle(new Request(`${origin}/oauth/authorize?${query}`));
    };
    for (const [callback, destination] of destinations) {
      const response = await authorize(callback);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-security-policy')).toBe(
        `default-src 'none'; form-action 'self' ${new URL(callback).origin}; base-uri 'none'; frame-ancestors 'none'`,
      );
      expect(response.headers.get('x-frame-options')).toBe('DENY');
      const html = await response.text();
      expect(html).toContain('<h1>Authorize Claude</h1>');
      expect(html).toContain(`<p>Approving sends access to ${destination}.</p>`);
    }
    const unregistered = await authorize('https://unregistered.test/callback');
    expect(unregistered.status).toBe(400);
    expect(unregistered.headers.get('content-security-policy')).toBeNull();
  });
  describe('last use of a grant', () => {
    const verifierText = 'a'.repeat(43);
    async function connectedIssuer(now: () => number) {
      const storage = new MemoryStorage();
      const store = new OAuthStore(storage);
      const issuer = hostedOAuth({
        issuer: 'https://issuer.test',
        resource: 'https://issuer.test/mcp',
        scopes: ['read'],
        startingScopes: ['read'],
        scopeDescriptions: { read: 'Read' },
        store,
        now,
        identity: {
          session: async () => null,
          signIn: async () => new Response(null, { status: 401 }),
          principalForGrant: async () => ({ delegableScopes: ['read'] }),
        },
      });
      const consent = {
        issuer: 'https://issuer.test',
        tenant: 'tenant',
        resource: 'https://issuer.test/mcp',
        scopes: ['read'],
        state: '',
        client: 'client',
        redirect: 'https://client.test/callback',
        csrf: 'csrf',
        binding: 'binding',
        subject: 'subject',
        challenge: createHash('sha256').update(verifierText).digest('base64url'),
        expiresAt: 4_102_444_800_000,
      };
      const binding = {
        issuer: consent.issuer,
        client: 'client',
        csrf: 'csrf',
        binding: 'binding',
        subject: 'subject',
      };
      await store.createConsent('transaction', consent);
      await store.approveConsent('transaction', binding, {
        grantId: 'grant',
        code: 'code',
        tenant: 'tenant',
        subject: 'subject',
        resource: consent.resource,
        scopes: ['read'],
      });
      await store.activateGrant('grant');
      await store.exchange({
        issuer: consent.issuer,
        code: 'code',
        client: 'client',
        redirect: consent.redirect,
        resource: consent.resource,
        verifier: verifierText,
        access: 'access',
        refresh: 'refresh',
        accessExpiresAt: Date.now() + 3_600_000,
        refreshExpiresAt: Date.now() + 7_200_000,
      });
      return { storage, store, issuer };
    }
    const lastUsed = async (issuer: Awaited<ReturnType<typeof connectedIssuer>>['issuer']) => {
      const apps = await issuer.listConnectedApps({ subject: 'subject', tenant: 'tenant' });
      return apps[0]?.lastUsedAt;
    };

    test('records a use, coalesces within a minute, and records again after it', async () => {
      let time = Date.parse('2026-01-01T00:00:00.000Z');
      const { storage, issuer } = await connectedIssuer(() => time);
      expect(await lastUsed(issuer)).toBeNull();
      const write = spyOn(storage, 'conditionalBatch');
      expect(await issuer.verifyAccessToken('access')).not.toBeNull();
      expect(write).toHaveBeenCalledTimes(1);
      expect(await lastUsed(issuer)).toBe('2026-01-01T00:00:00.000Z');
      time += 59_000;
      expect(await issuer.verifyAccessToken('access')).not.toBeNull();
      expect(write).toHaveBeenCalledTimes(1);
      expect(await lastUsed(issuer)).toBe('2026-01-01T00:00:00.000Z');
      time += 2_000;
      expect(await issuer.verifyAccessToken('access')).not.toBeNull();
      expect(write).toHaveBeenCalledTimes(2);
      expect(await lastUsed(issuer)).toBe('2026-01-01T00:01:01.000Z');
      storage[Symbol.dispose]();
    });

    test('a failed last-use write still accepts the token', async () => {
      const { storage, store, issuer } = await connectedIssuer(() => 1_000);
      const failing = spyOn(store, 'recordGrantUse').mockRejectedValue(new Error('unavailable'));
      const verified = await issuer.verifyAccessToken('access');
      expect(verified).toEqual(expect.objectContaining({ grantId: 'grant' }));
      expect(failing).toHaveBeenCalledTimes(1);
      storage[Symbol.dispose]();
    });

    test('an unavailable last-use read never rejects a token, a rotation or the inventory', async () => {
      const { storage, store, issuer } = await connectedIssuer(() => 1_000);
      const get = storage.get.bind(storage);
      spyOn(storage, 'get').mockImplementation(async (name: string) => {
        if (name.startsWith('oauth:grant-use:')) throw new Error('unavailable');
        return get(name);
      });
      const verified = await issuer.verifyAccessToken('access');
      expect(verified).toEqual(expect.objectContaining({ grantId: 'grant' }));
      expect(await lastUsed(issuer)).toBeNull();
      const rotated = await store.rotate({
        issuer: 'https://issuer.test',
        refresh: 'refresh',
        client: 'client',
        resource: 'https://issuer.test/mcp',
        access: 'next-access',
        nextRefresh: 'next-refresh',
        accessExpiresAt: Date.now() + 60_000,
        refreshExpiresAt: Date.now() + 60_000,
        scopes: ['read'],
      });
      expect(rotated).toBe('rotated');
      storage[Symbol.dispose]();
    });

    test('a use never resurrects a revoked grant', async () => {
      const { storage, store, issuer } = await connectedIssuer(() => 1_000);
      await store.revokeGrant('grant');
      expect(await issuer.verifyAccessToken('access')).toBeNull();
      expect(await store.recordGrantUse('grant', 5_000, 60_000)).toBe(false);
      const stored = await store.getGrant('grant');
      expect(stored?.active).toBe(false);
      storage[Symbol.dispose]();
    });

    test('a grant stored without lastUsedAt reads as null', async () => {
      const { storage, issuer } = await connectedIssuer(() => 1_000);
      for await (const [key, bytes] of storage.scan('oauth:grant:')) {
        const old = JSON.parse(new TextDecoder().decode(bytes));
        delete old.lastUsedAt;
        await storage.put(key, new TextEncoder().encode(JSON.stringify(old)));
      }
      expect(await lastUsed(issuer)).toBeNull();
      storage[Symbol.dispose]();
    });
  });

  describe('additional scopes', () => {
    const profileFor = (
      storage: MemoryStorage,
      delegableScopes: string[],
      overrides: { scopeDescriptions?: Record<string, string>; defaultScopes?: string[] } = {},
    ) =>
      hostedOAuth({
        stores: new OAuthStore(storage),
        defaultScopes: overrides.defaultScopes ?? ['read'],
        scopeDescriptions: overrides.scopeDescriptions ?? { read: 'Read' },
        identity: {
          session: async () => ({
            subject: 'subject',
            tenant: 'tenant',
            binding: 'session',
            stillSignedIn,
          }),
          signIn: async () => new Response(null, { status: 401 }),
          principalForGrant: async () => ({ delegableScopes }),
        },
      });
    const additionalScopes = { 'events:receive': 'Receive events' };
    const configuration = {
      origin: 'https://issuer.test',
      resourcePath: '/mcp',
      scopes: ['read'],
    };

    const approve = async (
      issuer: { handle(request: Request): Promise<Response> },
      scope: string | null,
    ) => {
      const request = (path: string, init?: RequestInit) =>
        issuer.handle(new Request(`https://issuer.test${path}`, init));
      const registration = await request('/oauth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Client',
          redirect_uris: ['https://client.test/callback'],
          token_endpoint_auth_method: 'none',
        }),
      }).then((result) => result.json());
      const verifier = 'v'.repeat(43);
      const query = new URLSearchParams({
        client_id: registration.client_id,
        redirect_uri: 'https://client.test/callback',
        response_type: 'code',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
        resource: 'https://issuer.test/mcp',
        ...(scope === null ? {} : { scope }),
      });
      const page = await request(`/oauth/authorize?${query}`);
      if (page.status !== 200) return { page, html: '', token: null };
      const html = await page.text();
      const approved = await request('/oauth/authorize', {
        method: 'POST',
        headers: {
          origin: 'https://issuer.test',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          transaction: /name="transaction" value="([^"]+)"/.exec(html)![1]!,
          csrf: /name="csrf" value="([^"]+)"/.exec(html)![1]!,
          client_id: registration.client_id,
          decision: 'approve',
        }),
      });
      const token = await request('/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: registration.client_id,
          code: new URL(approved.headers.get('location')!).searchParams.get('code')!,
          redirect_uri: 'https://client.test/callback',
          code_verifier: verifier,
          resource: 'https://issuer.test/mcp',
        }),
      }).then((result) => result.json());
      return { page, html, token };
    };

    test('lists the catalog scopes then the additional ones in discovery, consent and grants', async () => {
      using storage = new MemoryStorage();
      const issuer = profileFor(storage, ['read', 'events:receive']).configure({
        ...configuration,
        additionalScopes,
      });
      const metadata = await issuer
        .handle(new Request('https://issuer.test/.well-known/oauth-authorization-server'))
        .then((result) => result.json());
      expect(metadata.scopes_supported).toEqual(['read', 'events:receive']);
      const { html, token } = await approve(issuer, 'events:receive');
      expect(html).toContain('Receive events');
      expect(token.scope).toBe('events:receive');
      const grants = await issuer.listConnectedApps({ subject: 'subject', tenant: 'tenant' });
      expect(grants[0]!.permissions).toEqual([
        { scope: 'events:receive', description: 'Receive events', available: true },
      ]);
    });

    test('starts a client with exactly the default scopes', async () => {
      using storage = new MemoryStorage();
      const issuer = profileFor(storage, ['read', 'events:receive']).configure({
        ...configuration,
        additionalScopes,
      });
      const { token } = await approve(issuer, null);
      expect(token.scope).toBe('read');
    });

    test('starts with an additional scope only when the defaults list it', async () => {
      using storage = new MemoryStorage();
      const issuer = profileFor(storage, ['read', 'events:receive'], {
        defaultScopes: ['read', 'events:receive'],
      }).configure({ ...configuration, additionalScopes });
      const { token } = await approve(issuer, null);
      expect(token.scope.split(' ').toSorted()).toEqual(['events:receive', 'read']);
    });

    test('grants an additional scope only when it is delegable', async () => {
      using storage = new MemoryStorage();
      const issuer = profileFor(storage, ['read']).configure({
        ...configuration,
        additionalScopes,
      });
      const { page } = await approve(issuer, 'events:receive');
      expect(page.status).toBe(400);
      expect(await page.json()).toMatchObject({ error: 'invalid_scope' });
    });

    test('describes a grant with the additional description, or the bare name without it', async () => {
      using storage = new MemoryStorage();
      const profile = profileFor(storage, ['read', 'events:receive']);
      const first = profile.configure({ ...configuration, additionalScopes });
      await approve(first, 'events:receive');
      const identity = { subject: 'subject', tenant: 'tenant' };
      const described = await profile
        .configure({ ...configuration, additionalScopes })
        .listConnectedApps(identity);
      expect(described[0]!.permissions[0]!.description).toBe('Receive events');
      const bare = await profile.configure(configuration).listConnectedApps(identity);
      expect(bare[0]!.permissions[0]!.description).toBe('events:receive');
    });

    test.each([
      ['a catalog scope name', { read: 'Read again' }],
      ['a name outside the scope pattern', { 'bad scope': 'Bad' }],
      ['an empty name', { '': 'Empty' }],
      ['an empty description', { 'events:receive': '' }],
      ['a whitespace description', { 'events:receive': '  ' }],
    ])('refuses %s', (_label, additional) => {
      using storage = new MemoryStorage();
      expect(() =>
        profileFor(storage, ['read']).configure({ ...configuration, additionalScopes: additional }),
      ).toThrow(TypeError);
    });

    test('refuses a profile that also describes an additional scope', () => {
      using storage = new MemoryStorage();
      const profile = profileFor(storage, ['read'], {
        scopeDescriptions: { read: 'Read', 'events:receive': 'Receive events' },
      });
      expect(() => profile.configure({ ...configuration, additionalScopes })).toThrow(TypeError);
    });
  });
});

const deviceGrant = 'urn:ietf:params:oauth:grant-type:device_code';
const issuerOrigin = 'https://issuer.test';
const resource = 'https://issuer.test/mcp';
const verificationUri = 'https://issuer.test/device';
const owner = { subject: 'subject', tenant: 'tenant', stillSignedIn };
const epoch = Date.parse('2030-01-01T00:00:00.000Z');
const invalidConfiguration = new TypeError('Invalid OAuth configuration');

type DeviceOptions = {
  verificationUri: string;
  permittedScopes: string[];
  codeLifetimeSeconds?: number;
  intervalSeconds?: number;
  userCode?: { alphabet?: string; length?: number };
};
type RegisteredClient = { client_id: string; client_secret?: string };
type StartedCode = {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  interval: number;
};
type TokenResponse = {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope: string;
};

const deviceDefaults: DeviceOptions = { verificationUri, permittedScopes: ['read', 'write'] };

const directOptions = (store: OAuthStore, deviceAuthorization?: DeviceOptions) => ({
  issuer: issuerOrigin,
  resource,
  scopes: ['read', 'write', 'admin'],
  startingScopes: ['read', 'admin'],
  scopeDescriptions: { read: 'Read', write: 'Write', admin: 'Administer' },
  store,
  ...(deviceAuthorization === undefined ? {} : { deviceAuthorization }),
  identity: {
    session: async () => ({ ...owner, binding: 'session', stillSignedIn }),
    signIn: async () => new Response(null, { status: 401 }),
    principalForGrant: async () => ({ delegableScopes: ['read', 'write'] }),
  },
});

function deviceHarness(settings: { device?: DeviceOptions | null; storage?: MemoryStorage } = {}) {
  const storage = settings.storage ?? new MemoryStorage();
  const store = new OAuthStore(storage);
  const state: { now: number; delegable: string[] | null } = {
    now: epoch,
    delegable: ['read', 'write'],
  };
  const device = settings.device === undefined ? deviceDefaults : settings.device;
  const base = directOptions(store, device ?? undefined);
  const issuer = hostedOAuth({
    ...base,
    now: () => state.now,
    identity: {
      ...base.identity,
      principalForGrant: async () =>
        state.delegable === null ? null : { delegableScopes: [...state.delegable] },
    },
  });
  const request = (path: string, init?: RequestInit) =>
    issuer.handle(new Request(`${issuerOrigin}${path}`, init));
  const post = (path: string, fields: Record<string, string> | [string, string][]) =>
    request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields),
    });
  const registerResponse = (metadata: Record<string, unknown>) =>
    request('/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(metadata),
    });
  const register = async (metadata: Record<string, unknown> = {}) => {
    const response = await registerResponse({
      client_name: 'Shim',
      grant_types: [deviceGrant, 'refresh_token'],
      token_endpoint_auth_method: 'none',
      ...metadata,
    });
    expect(response.status).toBe(201);
    return (await response.json()) as RegisteredClient;
  };
  const credentials = (client: RegisteredClient): Record<string, string> => ({
    client_id: client.client_id,
    ...(client.client_secret === undefined ? {} : { client_secret: client.client_secret }),
  });
  const start = async (client: RegisteredClient, fields: Record<string, string> = {}) => {
    const response = await post('/oauth/device_authorization', {
      ...credentials(client),
      ...fields,
    });
    expect(response.status).toBe(200);
    return (await response.json()) as StartedCode;
  };
  const poll = (client: RegisteredClient, code: string, fields: Record<string, string> = {}) =>
    post('/oauth/token', {
      grant_type: deviceGrant,
      ...credentials(client),
      device_code: code,
      ...fields,
    });
  const grantId = async () => {
    const [grant] = await issuer.listConnectedApps(owner);
    return grant!.grantId;
  };
  return {
    storage,
    store,
    state,
    issuer,
    request,
    post,
    registerResponse,
    register,
    credentials,
    start,
    poll,
    grantId,
  };
}
type Harness = ReturnType<typeof deviceHarness>;

async function outcome(response: Response): Promise<[number, string]> {
  const payload = (await response.json()) as { error?: string };
  return [response.status, payload.error ?? 'tokens'];
}

async function storedValues(storage: MemoryStorage, prefix: string): Promise<[string, string][]> {
  const entries: [string, string][] = [];
  for await (const [key, bytes] of storage.scan(prefix))
    entries.push([key, new TextDecoder().decode(bytes)]);
  return entries;
}

async function storedRecords<T>(storage: MemoryStorage, prefix: string): Promise<T[]> {
  const entries = await storedValues(storage, prefix);
  return entries.map(([, value]) => JSON.parse(value) as T);
}

async function pollStatus(h: Harness, client: RegisteredClient, code: string): Promise<number> {
  const response = await h.poll(client, code);
  return response.status;
}

async function pollTokens(
  h: Harness,
  client: RegisteredClient,
  code: string,
): Promise<TokenResponse> {
  const response = await h.poll(client, code);
  expect(response.status).toBe(200);
  return (await response.json()) as TokenResponse;
}

/** Runs `competing` once, between a caller's reads and its next conditional write. */
function beforeWrite(storage: MemoryStorage, competing: () => Promise<unknown>) {
  const write = storage.conditionalBatch.bind(storage);
  const gap = { ran: false };
  spyOn(storage, 'conditionalBatch').mockImplementation(async (conditions, operations, limit) => {
    if (!gap.ran) {
      gap.ran = true;
      await competing();
    }
    return write(conditions, operations, limit);
  });
  return gap;
}

type CodeState =
  | 'unknown'
  | 'pending'
  | 'approved'
  | 'denied'
  | 'expired'
  | 'expired after approval'
  | 'exchanged'
  | 'grant revoked';

async function arrange(h: Harness, codeState: CodeState) {
  const client = await h.register();
  if (codeState === 'unknown')
    return { client, deviceCode: 'unknown-device-code', userCode: 'ZZZZ-ZZZZ' };
  const started = await h.start(client, { scope: 'read' });
  const code = { client, deviceCode: started.device_code, userCode: started.user_code };
  if (codeState === 'denied')
    expect(await h.issuer.denyDeviceCode(code.userCode, owner)).toBe('denied');
  if (['approved', 'expired after approval', 'exchanged', 'grant revoked'].includes(codeState))
    expect(await h.issuer.approveDeviceCode(code.userCode, owner)).toBe('approved');
  if (codeState === 'exchanged') expect(await pollStatus(h, client, code.deviceCode)).toBe(200);
  if (codeState === 'grant revoked')
    expect(await h.issuer.revokeConnectedApp(owner, await h.grantId())).toBe(true);
  if (codeState.startsWith('expired')) h.state.now += 600_000;
  return code;
}

describe('device authorization grant', () => {
  describe('configuration', () => {
    const accepted: [string, Partial<DeviceOptions>][] = [
      ['the required fields alone', {}],
      ['the shortest lifetime', { codeLifetimeSeconds: 60 }],
      ['the longest lifetime', { codeLifetimeSeconds: 1800 }],
      ['the shortest interval', { intervalSeconds: 1 }],
      ['the longest interval', { intervalSeconds: 60 }],
      ['a sixteen-character alphabet', { userCode: { alphabet: 'ABCDEFGHJKLMNPQR' } }],
      ['the shortest code', { userCode: { length: 6 } }],
      ['the longest code', { userCode: { length: 16 } }],
    ];
    const refused: [string, unknown][] = [
      ['a null configuration', null],
      ['a plain http page', { verificationUri: 'http://issuer.test/device' }],
      ['a relative page', { verificationUri: '/device' }],
      ['a page that is not a string', { verificationUri: 7 }],
      ['a page with a query', { verificationUri: `${verificationUri}?from=shim` }],
      ['a page with an empty query', { verificationUri: `${verificationUri}?` }],
      ['a page with a fragment', { verificationUri: `${verificationUri}#code` }],
      ['a page with an empty fragment', { verificationUri: `${verificationUri}#` }],
      ['no permitted scopes', { permittedScopes: [] }],
      ['permitted scopes that are not a list', { permittedScopes: 'read' }],
      ['a lifetime under a minute', { codeLifetimeSeconds: 59 }],
      ['a lifetime over thirty minutes', { codeLifetimeSeconds: 1801 }],
      ['a fractional lifetime', { codeLifetimeSeconds: 60.5 }],
      ['an interval under a second', { intervalSeconds: 0 }],
      ['an interval over a minute', { intervalSeconds: 61 }],
      ['an interval that is not a number', { intervalSeconds: Number.NaN }],
      ['fifteen distinct characters', { userCode: { alphabet: 'ABCDEFGHJKLMNPQ' } }],
      ['sixteen characters that repeat', { userCode: { alphabet: 'AABCDEFGHJKLMNPQ' } }],
      ['a lower-case alphabet', { userCode: { alphabet: 'abcdefghjklmnpqr' } }],
      ['punctuation in the alphabet', { userCode: { alphabet: 'ABCDEFGHJKLMNPQ-' } }],
      ['a code of five characters', { userCode: { length: 5 } }],
      ['a code of seventeen characters', { userCode: { length: 17 } }],
      ['a user code that is not an object', { userCode: 'BCDF' }],
    ];
    const merged = (change: unknown) =>
      (change === null ? null : { ...deviceDefaults, ...(change as object) }) as DeviceOptions;
    const profileOf = (device: DeviceOptions) => {
      const options = directOptions(new OAuthStore(new MemoryStorage()));
      return hostedOAuth({
        stores: options.store,
        defaultScopes: ['read'],
        scopeDescriptions: { read: 'Read', write: 'Write' },
        deviceAuthorization: device,
        identity: options.identity,
      });
    };
    const catalog = {
      origin: issuerOrigin,
      resourcePath: '/mcp',
      scopes: ['read', 'write'],
    };

    test.each(accepted)('accepts %s in both forms', (_label, change) => {
      const store = new OAuthStore(new MemoryStorage());
      expect(() => hostedOAuth(directOptions(store, merged(change)))).not.toThrow();
      const profile = profileOf(merged(change));
      expect(profile.deviceAuthorization).toBe(true);
      expect(() => profile.configure(catalog)).not.toThrow();
    });

    test.each(refused)('refuses %s in both forms at the hostedOAuth call', (_label, change) => {
      const store = new OAuthStore(new MemoryStorage());
      expect(() => hostedOAuth(directOptions(store, merged(change)))).toThrow(invalidConfiguration);
      expect(() => profileOf(merged(change))).toThrow(invalidConfiguration);
    });

    test('refuses a permitted scope the issuer does not have, where its scopes exist', () => {
      const unknown = merged({ permittedScopes: ['read', 'events:receive'] });
      const store = new OAuthStore(new MemoryStorage());
      expect(() => hostedOAuth(directOptions(store, unknown))).toThrow(invalidConfiguration);
      const profile = profileOf(unknown);
      expect(() => profile.configure(catalog)).toThrow(invalidConfiguration);
      expect(() =>
        profile.configure({ ...catalog, additionalScopes: { 'events:receive': 'Receive' } }),
      ).not.toThrow();
    });

    test('marks a profile object only when the grant is configured', () => {
      const options = directOptions(new OAuthStore(new MemoryStorage()));
      const profile = hostedOAuth({
        stores: options.store,
        defaultScopes: ['read'],
        scopeDescriptions: { read: 'Read' },
        identity: options.identity,
      });
      expect('deviceAuthorization' in profile).toBe(false);
    });

    test.each([
      ['by default', {}, /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/, 600, 5],
      [
        'from its configuration',
        {
          codeLifetimeSeconds: 60,
          intervalSeconds: 9,
          userCode: { alphabet: 'ABCDEFGHJKLMNPQR', length: 6 },
        },
        /^[ABCDEFGHJKLMNPQR]{4}-[ABCDEFGHJKLMNPQR]{2}$/,
        60,
        9,
      ],
      [
        'at the longest length',
        { userCode: { length: 16 } },
        /^([BCDFGHJKLMNPQRSTVWXZ]{4}-){3}[BCDFGHJKLMNPQRSTVWXZ]{4}$/,
        600,
        5,
      ],
    ])('issues codes shaped %s', async (_label, change, shape, lifetime, interval) => {
      const h = deviceHarness({ device: { ...deviceDefaults, ...change } });
      const started = await h.start(await h.register());
      expect(started.user_code).toMatch(shape);
      expect(started.expires_in).toBe(lifetime);
      expect(started.interval).toBe(interval);
      expect(started.verification_uri).toBe(verificationUri);
      expect(started.verification_uri_complete).toBe(
        `${verificationUri}?user_code=${started.user_code}`,
      );
      expect(started.device_code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });
  });

  describe('discovery and the unconfigured issuer', () => {
    const metadata = (device: object, grants: string[]) =>
      JSON.stringify({
        issuer: issuerOrigin,
        authorization_endpoint: `${issuerOrigin}/oauth/authorize`,
        token_endpoint: `${issuerOrigin}/oauth/token`,
        registration_endpoint: `${issuerOrigin}/oauth/register`,
        revocation_endpoint: `${issuerOrigin}/oauth/revoke`,
        ...device,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token', ...grants],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_post', 'none'],
        scopes_supported: ['read', 'write', 'admin'],
        client_id_metadata_document_supported: true,
        authorization_response_iss_parameter_supported: true,
      });

    test('advertises the endpoint and the grant only when configured', async () => {
      const configured = await deviceHarness().request('/.well-known/oauth-authorization-server');
      expect(await configured.text()).toBe(
        metadata({ device_authorization_endpoint: `${issuerOrigin}/oauth/device_authorization` }, [
          deviceGrant,
        ]),
      );
      const unconfigured = await deviceHarness({ device: null }).request(
        '/.well-known/oauth-authorization-server',
      );
      expect(await unconfigured.text()).toBe(metadata({}, []));
    });

    test('answers 404 at the device endpoint and refuses to register the grant', async () => {
      const h = deviceHarness({ device: null });
      const absent = await h.post('/oauth/device_authorization', { client_id: 'any' });
      expect(absent.status).toBe(404);
      for (const metadata of [
        { grant_types: [deviceGrant] },
        { grant_types: [deviceGrant], redirect_uris: ['https://client.test/callback'] },
        { grant_types: ['refresh_token'] },
      ])
        expect(await outcome(await h.registerResponse(metadata))).toEqual([
          400,
          'invalid_client_metadata',
        ]);
    });

    test('answers unsupported_grant_type after authenticating the client', async () => {
      const configured = deviceHarness();
      const client = await configured.register({
        token_endpoint_auth_method: 'client_secret_post',
      });
      const h = deviceHarness({ device: null, storage: configured.storage });
      expect(await outcome(await h.poll(client, 'code'))).toEqual([400, 'unsupported_grant_type']);
      expect(await outcome(await h.poll({ ...client, client_secret: 'wrong' }, 'code'))).toEqual([
        401,
        'invalid_client',
      ]);
      const browser = await h.register({
        grant_types: ['authorization_code'],
        redirect_uris: ['https://client.test/callback'],
      });
      expect(await outcome(await h.poll(browser, 'code'))).toEqual([400, 'unsupported_grant_type']);
    });

    test('answers the three functions without issuing or deciding anything', async () => {
      const h = deviceHarness({ device: null });
      h.state.delegable = null;
      expect(await h.issuer.lookupDeviceCode('BCDF-GHJK', owner)).toBeNull();
      expect(await h.issuer.approveDeviceCode('BCDF-GHJK', owner)).toBe('unavailable');
      expect(await h.issuer.denyDeviceCode('BCDF-GHJK', owner)).toBe('unavailable');
    });
  });

  describe('registration', () => {
    const callback = ['https://client.test/callback'];
    test.each([
      ['a device-only client', { grant_types: [deviceGrant] }, 201, []],
      ['a device and refresh client', { grant_types: [deviceGrant, 'refresh_token'] }, 201, []],
      [
        'a device client that names a callback',
        { grant_types: [deviceGrant], redirect_uris: callback },
        201,
        callback,
      ],
      [
        'a device and code client with a callback',
        { grant_types: [deviceGrant, 'authorization_code'], redirect_uris: callback },
        201,
        callback,
      ],
      [
        'a device and code client without one',
        { grant_types: [deviceGrant, 'authorization_code'] },
        400,
        null,
      ],
      ['a refresh-only client without one', { grant_types: ['refresh_token'] }, 400, null],
      ['no grant types and no callback', { grant_types: [] }, 400, null],
      ['the default grants and no callback', {}, 400, null],
      ['an empty callback list', { grant_types: [deviceGrant], redirect_uris: [] }, 400, null],
      [
        'a web device client with a loopback callback',
        {
          grant_types: [deviceGrant],
          redirect_uris: ['http://127.0.0.1/callback'],
          application_type: 'web',
        },
        400,
        null,
      ],
    ])('answers %s', async (_label, metadata, status, redirects) => {
      const h = deviceHarness();
      const response = await h.registerResponse(metadata);
      expect(response.status).toBe(status);
      const payload = (await response.json()) as {
        error?: string;
        client_id: string;
        redirect_uris: string[];
      };
      if (redirects === null) {
        expect(payload.error).toBe('invalid_client_metadata');
        return;
      }
      expect(payload.redirect_uris).toEqual(redirects);
      const stored = await h.store.getClient(payload.client_id);
      expect(stored?.redirectUris).toEqual(redirects);
    });

    test('lets a metadata document client that lists the grant use it', async () => {
      const clientId = 'https://shim.test/metadata';
      const options = directOptions(new OAuthStore(new MemoryStorage()), deviceDefaults);
      const issuer = hostedOAuth({
        ...options,
        clientMetadataDocumentFetch: {
          fetchImpl: async () =>
            Response.json({
              client_id: clientId,
              client_name: 'Document client',
              redirect_uris: ['https://shim.test/callback'],
              grant_types: [deviceGrant],
              token_endpoint_auth_method: 'none',
            }),
          lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
        },
      });
      const response = await issuer.handle(
        new Request(`${issuerOrigin}/oauth/device_authorization`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ client_id: clientId }),
        }),
      );
      expect(response.status).toBe(200);
    });
  });

  describe('the device authorization endpoint', () => {
    type Clients = { open: RegisteredClient; secret: RegisteredClient; browser: RegisteredClient };
    const clients = async (h: Harness): Promise<Clients> => ({
      open: await h.register(),
      secret: await h.register({ token_endpoint_auth_method: 'client_secret_post' }),
      browser: await h.register({
        grant_types: ['authorization_code'],
        redirect_uris: ['https://client.test/callback'],
        token_endpoint_auth_method: 'client_secret_post',
      }),
    });
    type Row = [
      string,
      (c: Clients) => Record<string, string> | [string, string][],
      number,
      string,
    ];
    const rows: Row[] = [
      ['a public client', (c) => ({ client_id: c.open.client_id }), 200, 'tokens'],
      [
        'a confidential client with its secret',
        (c) => ({ client_id: c.secret.client_id, client_secret: c.secret.client_secret! }),
        200,
        'tokens',
      ],
      ['no client', () => ({}), 401, 'invalid_client'],
      ['an unknown client', () => ({ client_id: 'unknown' }), 401, 'invalid_client'],
      [
        'a wrong secret',
        (c) => ({ client_id: c.secret.client_id, client_secret: 'wrong' }),
        401,
        'invalid_client',
      ],
      ['a missing secret', (c) => ({ client_id: c.secret.client_id }), 401, 'invalid_client'],
      [
        'a secret from a public client',
        (c) => ({ client_id: c.open.client_id, client_secret: 'any' }),
        401,
        'invalid_client',
      ],
      [
        'a client without the grant',
        (c) => ({ client_id: c.browser.client_id, client_secret: c.browser.client_secret! }),
        400,
        'unauthorized_client',
      ],
      [
        'a repeated field',
        (c) => [
          ['client_id', c.open.client_id],
          ['scope', 'read'],
          ['scope', 'write'],
        ],
        400,
        'invalid_request',
      ],
      ['the issuer resource', (c) => ({ client_id: c.open.client_id, resource }), 200, 'tokens'],
      [
        'another resource',
        (c) => ({ client_id: c.open.client_id, resource: 'https://other.test/mcp' }),
        400,
        'invalid_request',
      ],
      [
        'an empty resource',
        (c) => ({ client_id: c.open.client_id, resource: '' }),
        400,
        'invalid_request',
      ],
      [
        'labels of a hundred characters',
        (c) => ({ client_id: c.open.client_id, harness: 'h'.repeat(100), host: 'n'.repeat(100) }),
        200,
        'tokens',
      ],
      [
        'an over-long harness',
        (c) => ({ client_id: c.open.client_id, harness: 'h'.repeat(101) }),
        400,
        'invalid_request',
      ],
      [
        'an over-long host',
        (c) => ({ client_id: c.open.client_id, host: 'n'.repeat(101) }),
        400,
        'invalid_request',
      ],
      [
        'an empty harness',
        (c) => ({ client_id: c.open.client_id, harness: '' }),
        400,
        'invalid_request',
      ],
      [
        'a control character in the host',
        (c) => ({ client_id: c.open.client_id, host: 'laptop\nforged' }),
        400,
        'invalid_request',
      ],
      [
        'a bidirectional control in the harness',
        (c) => ({ client_id: c.open.client_id, harness: 'shim‮' }),
        400,
        'invalid_request',
      ],
      [
        'permitted scopes, spaced and repeated',
        (c) => ({ client_id: c.open.client_id, scope: ' write  read read ' }),
        200,
        'tokens',
      ],
      [
        'a scope outside the permitted ones',
        (c) => ({ client_id: c.open.client_id, scope: 'read admin' }),
        400,
        'invalid_scope',
      ],
      [
        'an unknown scope',
        (c) => ({ client_id: c.open.client_id, scope: 'delete' }),
        400,
        'invalid_scope',
      ],
      ['an empty scope', (c) => ({ client_id: c.open.client_id, scope: '' }), 400, 'invalid_scope'],
    ];

    test.each(rows)('answers %s', async (_label, fields, status, expected) => {
      const h = deviceHarness();
      const response = await h.post('/oauth/device_authorization', fields(await clients(h)));
      expect(await outcome(response)).toEqual([status, expected]);
      const issued = await storedValues(h.storage, 'oauth:device:');
      expect(issued).toHaveLength(status === 200 ? 1 : 0);
    });

    test.each([
      ['a JSON body', { 'content-type': 'application/json' }, '{"client_id":"x"}'],
      ['no content type', {}, new TextEncoder().encode('client_id=x')],
      ['no body', { 'content-type': 'application/x-www-form-urlencoded' }, null],
      [
        'an oversized body',
        { 'content-type': 'application/x-www-form-urlencoded' },
        `client_id=${'x'.repeat(16_385)}`,
      ],
    ])('refuses %s', async (_label, headers, payload) => {
      const response = await deviceHarness().request('/oauth/device_authorization', {
        method: 'POST',
        headers,
        body: payload,
      });
      expect(await outcome(response)).toEqual([400, 'invalid_request']);
    });

    test('answers 404 to a GET', async () => {
      const response = await deviceHarness().request('/oauth/device_authorization');
      expect(response.status).toBe(404);
    });

    test('refuses an omitted scope when no starting scope is permitted', async () => {
      const h = deviceHarness({ device: { verificationUri, permittedScopes: ['write'] } });
      const client = await h.register();
      expect(
        await outcome(await h.post('/oauth/device_authorization', { client_id: client.client_id })),
      ).toEqual([400, 'invalid_scope']);
    });

    test('draws another code when one collides, and gives up after a few', async () => {
      const h = deviceHarness();
      const client = await h.register();
      const write = h.storage.conditionalBatch.bind(h.storage);
      let refusals = 1;
      const spy = spyOn(h.storage, 'conditionalBatch').mockImplementation(
        async (conditions, operations, limit) =>
          refusals-- > 0 ? false : write(conditions, operations, limit),
      );
      await h.start(client);
      expect(spy).toHaveBeenCalledTimes(2);
      refusals = Number.POSITIVE_INFINITY;
      const response = await h.post('/oauth/device_authorization', {
        client_id: client.client_id,
      });
      expect(await outcome(response)).toEqual([500, 'server_error']);
      expect(await storedValues(h.storage, 'oauth:device:')).toHaveLength(1);
      expect(await storedValues(h.storage, 'oauth:user-code:')).toHaveLength(1);
    });
  });

  describe('code state crossed with each operation', () => {
    type Row = [
      CodeState,
      { lookup: boolean; approve: string; deny: string; poll: [number, string]; exchange: boolean },
    ];
    const refusedAs = (error: string) => ({
      lookup: false,
      approve: 'unavailable',
      deny: 'unavailable',
      poll: [400, error] as [number, string],
      exchange: false,
    });
    const rows: Row[] = [
      ['unknown', refusedAs('invalid_grant')],
      [
        'pending',
        {
          lookup: true,
          approve: 'approved',
          deny: 'denied',
          poll: [400, 'authorization_pending'],
          exchange: false,
        },
      ],
      [
        'approved',
        {
          lookup: false,
          approve: 'unavailable',
          deny: 'unavailable',
          poll: [200, 'tokens'],
          exchange: true,
        },
      ],
      ['denied', refusedAs('access_denied')],
      ['expired', refusedAs('expired_token')],
      ['expired after approval', refusedAs('expired_token')],
      ['exchanged', refusedAs('invalid_grant')],
      ['grant revoked', refusedAs('invalid_grant')],
    ];

    describe.each(rows)('a code that is %s', (codeState, expected) => {
      const arranged = async () => {
        const h = deviceHarness();
        return { h, ...(await arrange(h, codeState)) };
      };
      test('lookup', async () => {
        const { h, userCode } = await arranged();
        const details = await h.issuer.lookupDeviceCode(userCode, owner);
        expect(details !== null).toBe(expected.lookup);
      });
      test('approve', async () => {
        const { h, userCode } = await arranged();
        const decided: string = await h.issuer.approveDeviceCode(userCode, owner);
        expect(decided).toBe(expected.approve);
      });
      test('deny', async () => {
        const { h, userCode } = await arranged();
        const decided: string = await h.issuer.denyDeviceCode(userCode, owner);
        expect(decided).toBe(expected.deny);
      });
      test('poll', async () => {
        const { h, client, deviceCode } = await arranged();
        expect(await outcome(await h.poll(client, deviceCode))).toEqual(expected.poll);
      });
      test('exchange', async () => {
        const { h, client, deviceCode } = await arranged();
        const exchanged = await h.store.exchangeDeviceCode(
          {
            issuer: issuerOrigin,
            resource,
            deviceCode,
            client: client.client_id,
            access: 'access',
            refresh: 'refresh',
            accessExpiresAt: Date.now() + 60_000,
            refreshExpiresAt: Date.now() + 60_000,
          },
          h.state.now,
        );
        // The store fences the record and the grant; a revoked grant is refused here too.
        expect(exchanged).toBe(expected.exchange);
        expect((await h.store.getAccess('access')) !== null).toBe(expected.exchange);
      });
    });
  });

  describe('token endpoint refusals, in order', () => {
    type Context = {
      h: Harness;
      client: RegisteredClient;
      other: RegisteredClient;
      browser: RegisteredClient;
      deviceCode: string;
      userCode: string;
    };
    type Attempt = {
      as?: RegisteredClient;
      code?: string;
      fields?: Record<string, string>;
    };
    const approve = async ({ h, userCode }: Context) => {
      expect(await h.issuer.approveDeviceCode(userCode, owner)).toBe('approved');
    };
    const deny = async ({ h, userCode }: Context) => {
      expect(await h.issuer.denyDeviceCode(userCode, owner)).toBe('denied');
    };
    const revoke = async (context: Context) => {
      await approve(context);
      await context.h.issuer.revokeConnectedApp(owner, await context.h.grantId());
    };
    const expire = ({ h }: Context) => {
      h.state.now += 600_000;
    };
    const pollOnce = async ({ h, client, deviceCode }: Context) => {
      expect(await outcome(await h.poll(client, deviceCode))).toEqual([
        400,
        'authorization_pending',
      ]);
    };
    const wrongSecret = ({ client }: Context) => ({ ...client, client_secret: 'wrong' });
    const elsewhere = { resource: 'https://other.test/mcp' };
    type Row = [string, (context: Context) => Promise<Attempt> | Attempt, number, string];
    const rows: Row[] = [
      ['a wrong secret', (c) => ({ as: wrongSecret(c) }), 401, 'invalid_client'],
      ['an unknown client', () => ({ as: { client_id: 'unknown' } }), 401, 'invalid_client'],
      ['a client without the grant', (c) => ({ as: c.browser }), 400, 'unauthorized_client'],
      ['another resource', () => ({ fields: elsewhere }), 400, 'invalid_request'],
      ['the issuer resource', () => ({ fields: { resource } }), 400, 'authorization_pending'],
      ['an empty device code', () => ({ code: '' }), 400, 'invalid_grant'],
      ['an unknown device code', () => ({ code: 'unknown' }), 400, 'invalid_grant'],
      ["another client's code", (c) => ({ as: c.other }), 400, 'invalid_grant'],
      [
        'a revoked grant',
        async (c) => {
          await revoke(c);
          return {};
        },
        400,
        'invalid_grant',
      ],
      [
        'a principal that is gone',
        async (c) => {
          await approve(c);
          c.h.state.delegable = null;
          return {};
        },
        400,
        'invalid_grant',
      ],
      [
        'a principal no longer delegating the scope',
        async (c) => {
          await approve(c);
          c.h.state.delegable = ['write'];
          return {};
        },
        400,
        'invalid_grant',
      ],
      [
        'an expired code',
        (c) => {
          expire(c);
          return {};
        },
        400,
        'expired_token',
      ],
      [
        'a denied code',
        async (c) => {
          await deny(c);
          return {};
        },
        400,
        'access_denied',
      ],
      ['a pending code never polled', () => ({}), 400, 'authorization_pending'],
      [
        'a pending code polled too soon',
        async (c) => {
          await pollOnce(c);
          return {};
        },
        400,
        'slow_down',
      ],
      [
        'an approved code',
        async (c) => {
          await approve(c);
          return {};
        },
        200,
        'tokens',
      ],
      [
        'an approved code right after a pending poll',
        async (c) => {
          await pollOnce(c);
          await approve(c);
          return {};
        },
        200,
        'tokens',
      ],
      // Two refusals at once: the earlier one answers.
      [
        'a wrong secret over a missing grant',
        (c) => ({ as: { ...c.browser, client_secret: 'wrong' } }),
        401,
        'invalid_client',
      ],
      [
        'a missing grant over another resource',
        (c) => ({ as: c.browser, fields: elsewhere }),
        400,
        'unauthorized_client',
      ],
      [
        'another resource over an unknown code',
        () => ({ code: 'unknown', fields: elsewhere }),
        400,
        'invalid_request',
      ],
      [
        "another client's code over expiry",
        (c) => {
          expire(c);
          return { as: c.other };
        },
        400,
        'invalid_grant',
      ],
      [
        'a revoked grant over expiry',
        async (c) => {
          await revoke(c);
          expire(c);
          return {};
        },
        400,
        'invalid_grant',
      ],
      [
        'a lost principal over expiry',
        async (c) => {
          await approve(c);
          c.h.state.delegable = null;
          expire(c);
          return {};
        },
        400,
        'invalid_grant',
      ],
      [
        'expiry over a denial',
        async (c) => {
          await deny(c);
          expire(c);
          return {};
        },
        400,
        'expired_token',
      ],
      [
        'a denial over an early poll',
        async (c) => {
          await pollOnce(c);
          await deny(c);
          return {};
        },
        400,
        'access_denied',
      ],
      [
        'expiry over an early poll',
        async (c) => {
          c.h.state.now += 599_999;
          await pollOnce(c);
          c.h.state.now += 1;
          return {};
        },
        400,
        'expired_token',
      ],
    ];

    test.each(rows)('answers %s', async (_label, prepare, status, expected) => {
      const h = deviceHarness();
      const client = await h.register({ token_endpoint_auth_method: 'client_secret_post' });
      const other = await h.register();
      const browser = await h.register({
        grant_types: ['authorization_code'],
        redirect_uris: ['https://client.test/callback'],
        token_endpoint_auth_method: 'client_secret_post',
      });
      const started = await h.start(client, { scope: 'read' });
      const context: Context = {
        h,
        client,
        other,
        browser,
        deviceCode: started.device_code,
        userCode: started.user_code,
      };
      const attempt = await prepare(context);
      const response = await h.poll(
        attempt.as ?? client,
        attempt.code ?? context.deviceCode,
        attempt.fields,
      );
      expect(await outcome(response)).toEqual([status, expected]);
    });

    test.each([
      [
        'a repeated device code',
        [
          ['device_code', 'a'],
          ['device_code', 'b'],
        ] as const,
      ],
      [
        'a repeated client',
        [
          ['client_id', 'a'],
          ['client_id', 'b'],
        ] as const,
      ],
    ])('refuses %s', async (_label, repeated) => {
      const response = await deviceHarness().post('/oauth/token', [
        ['grant_type', deviceGrant],
        ...repeated.map(([name, value]): [string, string] => [name, value]),
      ]);
      expect(await outcome(response)).toEqual([400, 'invalid_request']);
    });

    test('refuses a missing device code and a wrong content type', async () => {
      const h = deviceHarness();
      const client = await h.register();
      expect(
        await outcome(
          await h.post('/oauth/token', { grant_type: deviceGrant, client_id: client.client_id }),
        ),
      ).toEqual([400, 'invalid_grant']);
      const response = await h.request('/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ grant_type: deviceGrant, client_id: client.client_id }),
      });
      expect(await outcome(response)).toEqual([400, 'invalid_request']);
    });

    test('omits the refresh token for a client without that grant', async () => {
      const h = deviceHarness();
      const client = await h.register({ grant_types: [deviceGrant] });
      const started = await h.start(client);
      await h.issuer.approveDeviceCode(started.user_code, owner);
      const response = await h.poll(client, started.device_code);
      expect(response.status).toBe(200);
      const tokens = (await response.json()) as TokenResponse;
      expect(tokens).not.toHaveProperty('refresh_token');
      expect(await storedValues(h.storage, 'oauth:refresh:')).toHaveLength(0);
    });
  });

  describe('what the signed-in member sees and decides', () => {
    const pending = async (fields: Record<string, string> = {}) => {
      const h = deviceHarness();
      const client = await h.register();
      const started = await h.start(client, fields);
      return { h, client, userCode: started.user_code, deviceCode: started.device_code };
    };

    test('describes an explicit request, including what the member cannot delegate', async () => {
      const { h, userCode } = await pending({
        scope: 'write read',
        harness: 'Claude Code',
        host: 'laptop',
      });
      h.state.delegable = ['read'];
      expect(await h.issuer.lookupDeviceCode(userCode, owner)).toEqual({
        clientName: 'Shim',
        harness: 'Claude Code',
        host: 'laptop',
        permissions: [
          { scope: 'read', description: 'Read', available: true },
          { scope: 'write', description: 'Write', available: false },
        ],
        expiresAt: '2030-01-01T00:10:00.000Z',
      });
      expect(await h.issuer.approveDeviceCode(userCode, owner)).toBe('forbidden');
      expect(await storedValues(h.storage, 'oauth:grant:')).toHaveLength(0);
    });

    test('lists and grants only the delegable starting scopes of a defaulted request', async () => {
      const h = deviceHarness({ device: { verificationUri, permittedScopes: ['read', 'admin'] } });
      const client = await h.register();
      const started = await h.start(client);
      expect(await h.issuer.lookupDeviceCode(started.user_code, owner)).toEqual(
        expect.objectContaining({
          harness: null,
          host: null,
          permissions: [{ scope: 'read', description: 'Read', available: true }],
        }),
      );
      expect(await h.issuer.approveDeviceCode(started.user_code, owner)).toBe('approved');
      const response = await h.poll(client, started.device_code);
      expect(((await response.json()) as TokenResponse).scope).toBe('read');
    });

    test('forbids a defaulted request the member delegates nothing of', async () => {
      const { h, userCode } = await pending();
      h.state.delegable = ['write'];
      expect(await h.issuer.lookupDeviceCode(userCode, owner)).toEqual(
        expect.objectContaining({ permissions: [] }),
      );
      expect(await h.issuer.approveDeviceCode(userCode, owner)).toBe('forbidden');
    });

    test('refuses an identity without a principal, and deny leaves its code pending', async () => {
      const { h, userCode } = await pending();
      h.state.delegable = null;
      for (const typed of [userCode, 'unknown'])
        expect(await throwingRejectionOf(h.issuer.lookupDeviceCode(typed, owner))).toThrow(
          'Forbidden',
        );
      expect(await h.issuer.approveDeviceCode(userCode, owner)).toBe('forbidden');
      expect(await h.issuer.denyDeviceCode(userCode, owner)).toBe('unavailable');
      h.state.delegable = ['read'];
      expect(await h.issuer.lookupDeviceCode(userCode, owner)).not.toBeNull();
    });

    test.each([
      [
        'lower case without the hyphen',
        (code: string) => code.replace('-', '').toLowerCase(),
        true,
      ],
      ['spaces in place of the hyphen', (code: string) => ` ${code.replace('-', ' ')} `, true],
      ['extra hyphens', (code: string) => code.replaceAll(/([A-Z])/g, '$1-'), true],
      ['a character outside the alphabet', (code: string) => `${code.slice(0, -1)}A`, false],
      ['punctuation', (code: string) => `${code}.`, false],
      ['a tab', (code: string) => code.replace('-', '\t'), false],
      ['nothing', () => '', false],
      ['only separators', () => ' - ', false],
      ['one character short', (code: string) => code.slice(0, -1), false],
      ['a value that is not a string', () => undefined as unknown as string, false],
    ])('reads a user code typed with %s', async (_label, typed, found) => {
      const { h, userCode } = await pending();
      expect((await h.issuer.lookupDeviceCode(typed(userCode), owner)) !== null).toBe(found);
      expect((await h.issuer.approveDeviceCode(typed(userCode), owner)) === 'approved').toBe(found);
    });

    test('never folds a non-ASCII letter into a code', async () => {
      const h = deviceHarness({
        device: { ...deviceDefaults, userCode: { alphabet: 'ABCDEFGHIJKLMNOS', length: 6 } },
      });
      const client = await h.register();
      // Draw until a code holds an S, which the long s upper-cases to.
      let started = await h.start(client);
      for (let draw = 0; draw < 200 && !started.user_code.includes('S'); draw += 1)
        started = await h.start(client);
      expect(started.user_code).toContain('S');
      const folded = started.user_code.replace('S', 'ſ');
      expect(await h.issuer.lookupDeviceCode(folded, owner)).toBeNull();
    });

    test('writes nothing redeemable when the session is no longer signed in', async () => {
      const { h, userCode, client, deviceCode } = await pending();
      const gone = { ...owner, stillSignedIn: async () => false };
      expect(await h.issuer.approveDeviceCode(userCode, gone)).toBe('unavailable');
      expect(await storedValues(h.storage, 'oauth:grant:')).toHaveLength(0);
      expect(await outcome(await h.poll(client, deviceCode))).toEqual([
        400,
        'authorization_pending',
      ]);
      expect(await h.issuer.approveDeviceCode(userCode, owner)).toBe('approved');
    });

    test('reads the identity once, before it waits', async () => {
      const { h, userCode } = await pending();
      const identity = { ...owner };
      const approval = h.issuer.approveDeviceCode(userCode, identity);
      identity.subject = 'intruder';
      identity.stillSignedIn = async () => false;
      expect(await approval).toBe('approved');
      expect(await storedRecords<{ subject: string }>(h.storage, 'oauth:grant:')).toEqual([
        expect.objectContaining({ subject: 'subject' }),
      ]);
    });

    test('answers only for its own issuer and resource', async () => {
      const { h, userCode } = await pending();
      for (const change of [
        { resource: 'https://issuer.test/other' },
        { issuer: 'https://b.test' },
      ]) {
        const neighbor = hostedOAuth({
          ...directOptions(h.store, deviceDefaults),
          now: () => h.state.now,
          ...change,
        });
        expect(await neighbor.lookupDeviceCode(userCode, owner)).toBeNull();
        expect(await neighbor.approveDeviceCode(userCode, owner)).toBe('unavailable');
        expect(await neighbor.denyDeviceCode(userCode, owner)).toBe('unavailable');
      }
    });
  });

  describe('the grant', () => {
    test('stores no device code or user code in any key or value', async () => {
      const h = deviceHarness();
      const client = await h.register();
      const started = await h.start(client);
      const secrets = [started.device_code, started.user_code, started.user_code.replace('-', '')];
      const scan = async () => {
        const entries = await storedValues(h.storage, '');
        expect(entries.length).toBeGreaterThan(0);
        for (const secret of secrets)
          for (const [key, value] of entries) {
            expect(key).not.toContain(secret);
            expect(value).not.toContain(secret);
          }
      };
      await scan();
      expect(await h.issuer.approveDeviceCode(started.user_code, owner)).toBe('approved');
      await scan();
      expect(await pollStatus(h, client, started.device_code)).toBe(200);
      await scan();
      expect(await storedValues(h.storage, 'oauth:device:')).toHaveLength(0);
      expect(await storedValues(h.storage, 'oauth:user-code:')).toHaveLength(0);
    });

    test('is listed from approval, records use, and revokes both tokens', async () => {
      const h = deviceHarness();
      const client = await h.register();
      const started = await h.start(client);
      expect(await h.issuer.listConnectedApps(owner)).toEqual([]);
      h.state.now += 1_000;
      await h.issuer.approveDeviceCode(started.user_code, owner);
      expect(await h.issuer.listConnectedApps(owner)).toEqual([
        expect.objectContaining({
          clientName: 'Shim',
          approvedAt: epoch + 1_000,
          lastUsedAt: null,
        }),
      ]);
      const tokens = await pollTokens(h, client, started.device_code);
      // Token lifetimes stay on the real clock even though the injected one is years ahead.
      expect(tokens.expires_in).toBe(3600);
      const verified = await h.issuer.verifyAccessToken(tokens.access_token);
      expect(verified!.expiresAt).toBeLessThan(epoch);
      expect(verified!.expiresAt).toBeGreaterThan(Date.now());
      const [listed] = await h.issuer.listConnectedApps(owner);
      expect(listed!.lastUsedAt).toBe(new Date(epoch + 1_000).toISOString());
      expect(await h.issuer.revokeConnectedApp(owner, listed!.grantId)).toBe(true);
      expect(await h.issuer.verifyAccessToken(tokens.access_token)).toBeNull();
      const refreshed = await h.post('/oauth/token', {
        grant_type: 'refresh_token',
        client_id: client.client_id,
        refresh_token: tokens.refresh_token!,
        resource,
      });
      expect(await outcome(refreshed)).toEqual([400, 'invalid_grant']);
    });

    test('refreshes like any other grant', async () => {
      const h = deviceHarness();
      const client = await h.register();
      const started = await h.start(client);
      await h.issuer.approveDeviceCode(started.user_code, owner);
      const tokens = await pollTokens(h, client, started.device_code);
      const refreshed = await h.post('/oauth/token', {
        grant_type: 'refresh_token',
        client_id: client.client_id,
        refresh_token: tokens.refresh_token!,
        resource,
      });
      expect(refreshed.status).toBe(200);
    });
  });

  describe('the injected clock', () => {
    const pending = async () => {
      const h = deviceHarness();
      const client = await h.register();
      const started = await h.start(client);
      const poll = async () => outcome(await h.poll(client, started.device_code));
      return { h, userCode: started.user_code, poll };
    };

    test('keeps a code pending a millisecond before it expires and not at that moment', async () => {
      const { h, userCode, poll } = await pending();
      h.state.now = epoch + 599_999;
      expect(await h.issuer.lookupDeviceCode(userCode, owner)).not.toBeNull();
      expect(await poll()).toEqual([400, 'authorization_pending']);
      h.state.now = epoch + 600_000;
      expect(await h.issuer.lookupDeviceCode(userCode, owner)).toBeNull();
      expect(await h.issuer.approveDeviceCode(userCode, owner)).toBe('unavailable');
      expect(await h.issuer.denyDeviceCode(userCode, owner)).toBe('unavailable');
      expect(await poll()).toEqual([400, 'expired_token']);
    });

    test('slows a poll inside the interval and accepts one at the interval', async () => {
      const { h, poll } = await pending();
      expect(await poll()).toEqual([400, 'authorization_pending']);
      h.state.now += 5_000;
      expect(await poll()).toEqual([400, 'authorization_pending']);
      h.state.now += 4_999;
      expect(await poll()).toEqual([400, 'slow_down']);
    });

    test('adds five seconds for each slow_down', async () => {
      const { h, poll } = await pending();
      const interval = async () => {
        const [record] = await storedRecords<{ interval: number; polledAt: number }>(
          h.storage,
          'oauth:device:',
        );
        return record!;
      };
      await poll();
      expect(await poll()).toEqual([400, 'slow_down']);
      expect(await poll()).toEqual([400, 'slow_down']);
      expect(await interval()).toEqual(expect.objectContaining({ interval: 15, polledAt: epoch }));
      h.state.now += 14_999;
      expect(await poll()).toEqual([400, 'slow_down']);
      h.state.now += 20_000;
      expect(await poll()).toEqual([400, 'authorization_pending']);
      const record = await interval();
      expect(record.interval).toBe(20);
    });
  });

  describe('interleavings', () => {
    const pending = async () => {
      const h = deviceHarness();
      const client = await h.register();
      const started = await h.start(client);
      const userCode = started.user_code;
      const poll = async () => outcome(await h.poll(client, started.device_code));
      const approve = () => h.issuer.approveDeviceCode(userCode, owner);
      const deny = () => h.issuer.denyDeviceCode(userCode, owner);
      const record = async () => {
        const records = await storedRecords<{
          status: string;
          interval: number;
          polledAt: number | null;
        }>(h.storage, 'oauth:device:');
        return records[0];
      };
      const grants = () => storedValues(h.storage, 'oauth:grant:');
      return { h, userCode, poll, approve, deny, record, grants };
    };

    test('gives one of two polls of an approved code the tokens', async () => {
      const { h, poll, approve } = await pending();
      await approve();
      let competing: [number, string] | undefined;
      const gap = beforeWrite(h.storage, async () => (competing = await poll()));
      expect(await poll()).toEqual([400, 'invalid_grant']);
      expect(gap.ran).toBe(true);
      expect(competing).toEqual([200, 'tokens']);
      expect(await storedValues(h.storage, 'oauth:access:')).toHaveLength(1);
    });

    test('lets a denial that lands first beat an approval', async () => {
      const { h, approve, deny, record, grants } = await pending();
      let competing: string | undefined;
      const gap = beforeWrite(h.storage, async () => (competing = await deny()));
      expect(await approve()).toBe('unavailable');
      expect(gap.ran).toBe(true);
      expect(competing).toBe('denied');
      expect((await record())!.status).toBe('denied');
      expect(await grants()).toHaveLength(0);
    });

    test('lets an approval that lands first beat a denial', async () => {
      const { h, approve, deny, record, grants } = await pending();
      let competing: string | undefined;
      const gap = beforeWrite(h.storage, async () => (competing = await approve()));
      expect(await deny()).toBe('unavailable');
      expect(gap.ran).toBe(true);
      expect(competing).toBe('approved');
      expect((await record())!.status).toBe('approved');
      expect(await grants()).toHaveLength(1);
    });

    test('creates one grant for two approvals', async () => {
      const { h, approve, grants } = await pending();
      let competing: string | undefined;
      const gap = beforeWrite(h.storage, async () => (competing = await approve()));
      expect(await approve()).toBe('unavailable');
      expect(gap.ran).toBe(true);
      expect(competing).toBe('approved');
      expect(await grants()).toHaveLength(1);
    });

    test('keeps a poll recorded while an approval is being written', async () => {
      const { h, poll, approve, record } = await pending();
      const gap = beforeWrite(h.storage, poll);
      expect(await approve()).toBe('approved');
      expect(gap.ran).toBe(true);
      expect(await record()).toEqual(
        expect.objectContaining({ status: 'approved', polledAt: epoch, interval: 5 }),
      );
    });

    test('keeps a slow_down recorded while an approval is being written', async () => {
      const { h, poll, approve, record } = await pending();
      await poll();
      let competing: [number, string] | undefined;
      const gap = beforeWrite(h.storage, async () => (competing = await poll()));
      expect(await approve()).toBe('approved');
      expect(gap.ran).toBe(true);
      expect(competing).toEqual([400, 'slow_down']);
      expect(await record()).toEqual(expect.objectContaining({ status: 'approved', interval: 10 }));
    });

    test('keeps a poll recorded while a denial is being written', async () => {
      const { h, poll, deny, record } = await pending();
      const gap = beforeWrite(h.storage, poll);
      expect(await deny()).toBe('denied');
      expect(gap.ran).toBe(true);
      expect(await record()).toEqual(
        expect.objectContaining({ status: 'denied', polledAt: epoch }),
      );
    });

    test('collects tokens when the approval lands while a poll records itself', async () => {
      const { h, poll, approve } = await pending();
      const gap = beforeWrite(h.storage, approve);
      expect(await poll()).toEqual([200, 'tokens']);
      expect(gap.ran).toBe(true);
    });

    test('keeps the denial that lands while a poll records itself', async () => {
      const { h, poll, deny, record } = await pending();
      const gap = beforeWrite(h.storage, deny);
      expect(await poll()).toEqual([400, 'access_denied']);
      expect(gap.ran).toBe(true);
      expect((await record())!.status).toBe('denied');
    });

    test('finds the code collected by another poll while recording itself', async () => {
      const { h, poll, approve } = await pending();
      const gap = beforeWrite(h.storage, async () => {
        await approve();
        expect(await poll()).toEqual([200, 'tokens']);
      });
      expect(await poll()).toEqual([400, 'invalid_grant']);
      expect(gap.ran).toBe(true);
    });

    test('records both of two simultaneous polls', async () => {
      const { h, poll, record } = await pending();
      let competing: [number, string] | undefined;
      const gap = beforeWrite(h.storage, async () => (competing = await poll()));
      expect(await poll()).toEqual([400, 'slow_down']);
      expect(gap.ran).toBe(true);
      expect(competing).toEqual([400, 'authorization_pending']);
      expect((await record())!.interval).toBe(10);
    });

    test('issues nothing when the grant is revoked while the code is exchanged', async () => {
      const { h, poll, approve } = await pending();
      await approve();
      const grantId = await h.grantId();
      const gap = beforeWrite(h.storage, () => h.issuer.revokeConnectedApp(owner, grantId));
      expect(await poll()).toEqual([400, 'invalid_grant']);
      expect(gap.ran).toBe(true);
      expect(await storedValues(h.storage, 'oauth:access:')).toHaveLength(0);
      expect(await storedValues(h.storage, 'oauth:refresh:')).toHaveLength(0);
    });

    test('rechecks what the member delegates between lookup and approval', async () => {
      const { h, userCode, approve, grants } = await pending();
      expect(await h.issuer.lookupDeviceCode(userCode, owner)).not.toBeNull();
      h.state.delegable = ['write'];
      expect(await approve()).toBe('forbidden');
      expect(await grants()).toHaveLength(0);
    });
  });

  describe('an approval around its second look', () => {
    const pending = async () => {
      const h = deviceHarness();
      const client = await h.register();
      const started = await h.start(client);
      const grants = () => storedRecords<{ active: boolean }>(h.storage, 'oauth:grant:');
      const poll = async () => outcome(await h.poll(client, started.device_code));
      return { h, userCode: started.user_code, grants, poll };
    };
    /** An identity whose second look runs `during` and then answers `live`. */
    const looking = (during: () => Promise<unknown>, live = true) => ({
      ...owner,
      async stillSignedIn() {
        await during();
        return live;
      },
    });
    const waiting = [400, 'authorization_pending'] as const;

    test('tells a device that asks in between to keep waiting', async () => {
      const { h, userCode, poll } = await pending();
      const identity = looking(async () => expect(await poll()).toEqual([...waiting]));
      expect(await h.issuer.approveDeviceCode(userCode, identity)).toBe('approved');
      h.state.now += 10_000;
      expect(await poll()).toEqual([200, 'tokens']);
    });

    test('reads again when a poll rewrites the record as it activates', async () => {
      const { h, userCode, poll } = await pending();
      let gap: { readonly ran: boolean } | undefined;
      const identity = looking(async () => {
        gap = beforeWrite(h.storage, poll);
      });
      expect(await h.issuer.approveDeviceCode(userCode, identity)).toBe('approved');
      expect(gap?.ran).toBe(true);
    });

    test('loses to a denial', async () => {
      const { h, userCode, grants, poll } = await pending();
      const identity = looking(async () =>
        expect(await h.issuer.denyDeviceCode(userCode, owner)).toBe('denied'),
      );
      expect(await h.issuer.approveDeviceCode(userCode, identity)).toBe('unavailable');
      expect(await grants()).toEqual([]);
      expect(await poll()).toEqual([400, 'access_denied']);
    });

    test('loses to a later approval, which deletes its grant', async () => {
      const { h, userCode, grants } = await pending();
      const identity = looking(async () =>
        expect(await h.issuer.approveDeviceCode(userCode, owner)).toBe('approved'),
      );
      expect(await h.issuer.approveDeviceCode(userCode, identity)).toBe('unavailable');
      expect(await grants()).toEqual([expect.objectContaining({ active: true })]);
    });

    test('replaces the grant of an approval that never finished', async () => {
      const { h, userCode, grants } = await pending();
      await h.store.approveDeviceCode(
        userCode,
        {
          issuer: issuerOrigin,
          resource: `${issuerOrigin}/mcp`,
          grantId: 'abandoned',
          subject: 'subject',
          tenant: 'tenant',
          scopes: ['read'],
        },
        h.state.now,
      );
      expect(await h.issuer.approveDeviceCode(userCode, owner)).toBe('approved');
      expect(await grants()).toHaveLength(1);
    });

    test('is refused when the code expires during the look', async () => {
      const { h, userCode, grants } = await pending();
      const identity = looking(async () => {
        h.state.now += 600_000;
      });
      expect(await h.issuer.approveDeviceCode(userCode, identity)).toBe('unavailable');
      expect(await grants()).toEqual([]);
    });

    test('leaves nothing when the look itself fails', async () => {
      const { h, userCode, grants, poll } = await pending();
      const identity = looking(async () => {
        throw new Error('store read failed');
      });
      await throwingRejectionOf(h.issuer.approveDeviceCode(userCode, identity));
      expect(await grants()).toEqual([]);
      expect(await poll()).toEqual([...waiting]);
    });

    test('succeeds when the activating write lands and reports failure', async () => {
      const { h, userCode, grants } = await pending();
      const write = h.storage.conditionalBatch.bind(h.storage);
      const identity = looking(async () => {
        spyOn(h.storage, 'conditionalBatch').mockImplementationOnce(async (...input) => {
          await write(...input);
          throw new Error('reply lost');
        });
      });
      expect(await h.issuer.approveDeviceCode(userCode, identity)).toBe('approved');
      expect(await grants()).toEqual([expect.objectContaining({ active: true })]);
    });

    test('rejects an identity with no second look, writing nothing', async () => {
      const { h, userCode, grants } = await pending();
      const identity = { subject: 'subject', tenant: 'tenant' } as typeof owner;
      await throwingRejectionOf(h.issuer.approveDeviceCode(userCode, identity));
      expect(await grants()).toEqual([]);
      expect(await h.issuer.lookupDeviceCode(userCode, identity)).not.toBeNull();
      expect(await h.issuer.denyDeviceCode(userCode, identity)).toBe('denied');
    });
  });
});
