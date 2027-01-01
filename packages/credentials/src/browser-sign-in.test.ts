import { MemoryStorage } from '@lostgradient/storage';
import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';
import { createApplication } from '@lostgradient/velveteen/server';
import { expect, expectTypeOf, setSystemTime, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as client from 'openid-client';
import {
  createBrowserSignIn,
  github,
  oidc,
  type BrowserSignInOptions,
  type GithubEmail,
} from './browser-sign-in.ts';

test('requires storage with atomic conditional writes', () => {
  using storage = new MemoryStorage();
  const unsupported = new Proxy(storage, {
    get(target, property, receiver) {
      if (property === 'capabilities')
        return () => ({ ...target.capabilities(), conditionalBatch: false });
      return Reflect.get(target, property, receiver);
    },
  });
  expect(() =>
    createBrowserSignIn({
      publicOrigin: 'https://app.example',
      storage: unsupported,
      workspaceId: 'workspace',
      cookieName: 'session',
      provider: {} as never,
      resolveAccount: async () => 'account',
      resolveMembership: async () => ({ workspaceId: 'workspace' }),
    }),
  ).toThrow();
});

test('snapshots OIDC discovery inputs before the first request', async () => {
  const calls: string[] = [];
  const configuredFetch: client.CustomFetch = async (url) => {
    calls.push(url);
    return Response.json({
      issuer: 'https://identity.test',
      authorization_endpoint: 'https://identity.test/authorize',
      token_endpoint: 'https://identity.test/token',
      jwks_uri: 'https://identity.test/jwks',
      response_types_supported: ['code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
    });
  };
  const options = {
    issuer: 'https://identity.test',
    clientId: 'application',
    clientSecret: 'secret',
    fetch: configuredFetch,
  };
  const provider = oidc(options);
  options.issuer = 'https://changed.test';
  options.clientId = 'changed-client';
  options.clientSecret = 'changed-secret';
  options.fetch = async () => {
    throw new Error('The provider should use the original Fetch implementation');
  };

  const configuration = await provider();

  expect(calls).toEqual(['https://identity.test/.well-known/openid-configuration']);
  expect(configuration.serverMetadata().issuer).toBe('https://identity.test');
  expect(configuration.clientMetadata().client_id).toBe('application');
});

const base64 = (value: Uint8Array) => Buffer.from(value).toString('base64url');
const json = (value: unknown) => base64(new TextEncoder().encode(JSON.stringify(value)));

for (const mounted of [false, true]) {
  test(`browser sign-in lifecycle (${mounted ? 'Velveteen' : 'Fetch'})`, async () => {
    const keys = await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    );
    const jwk = await crypto.subtle.exportKey('jwk', keys.publicKey);
    let issuer = '',
      subject = 'first',
      fault = '';
    const codes = new Map<
      string,
      { nonce: string; challenge: string; subject: string; redirect: string }
    >();
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === '/.well-known/openid-configuration')
          return Response.json({
            issuer,
            authorization_endpoint: `${issuer}/authorize`,
            token_endpoint: `${issuer}/token`,
            jwks_uri: `${issuer}/jwks`,
            response_types_supported: ['code'],
            subject_types_supported: ['public'],
            id_token_signing_alg_values_supported: ['RS256'],
            code_challenge_methods_supported: ['S256'],
          });
        if (url.pathname === '/jwks')
          return Response.json({ keys: [{ ...jwk, kid: 'key', alg: 'RS256', use: 'sig' }] });
        if (url.pathname === '/authorize') {
          const code = crypto.randomUUID();
          const redirect = url.searchParams.get('redirect_uri')!;
          codes.set(code, {
            nonce: url.searchParams.get('nonce')!,
            challenge: url.searchParams.get('code_challenge')!,
            subject,
            redirect,
          });
          const callback = new URL(redirect);
          callback.searchParams.set('code', code);
          callback.searchParams.set('state', url.searchParams.get('state')!);
          return Response.redirect(callback, 302);
        }
        if (url.pathname !== '/token') return new Response('Not Found', { status: 404 });
        const body = new URLSearchParams(await request.text());
        const code = body.get('code') ?? '';
        const grant = codes.get(code);
        codes.delete(code);
        if (
          !grant ||
          body.get('redirect_uri') !== grant.redirect ||
          (await client.calculatePKCECodeChallenge(body.get('code_verifier') ?? '')) !==
            grant.challenge
        )
          return Response.json({ error: 'invalid_grant' }, { status: 400 });
        const now = Math.floor(Date.now() / 1000);
        const claims = {
          iss: fault === 'issuer' ? 'https://wrong.test' : issuer,
          sub: fault === 'subject' ? '' : grant.subject,
          aud: fault === 'audience' ? 'wrong' : 'application',
          iat: now,
          exp: fault === 'expiry' ? now - 300 : now + 600,
          nonce: fault === 'nonce' ? 'wrong' : grant.nonce,
          email: 'same@example.test',
        };
        const payload = `${json({ alg: 'RS256', kid: 'key' })}.${json(claims)}`;
        const signature = await crypto.subtle.sign(
          'RSASSA-PKCS1-v1_5',
          keys.privateKey,
          new TextEncoder().encode(payload),
        );
        return Response.json({
          access_token: 'upstream-secret',
          token_type: 'Bearer',
          id_token: `${payload}.${fault === 'signature' ? base64(new Uint8Array(signature).fill(1)) : base64(new Uint8Array(signature))}`,
        });
      },
    });
    using issuerCleanup = { [Symbol.dispose]: () => server.stop(true) };
    void issuerCleanup;
    issuer = `http://127.0.0.1:${server.port}`;
    const configuration = await client.discovery(
      new URL(issuer),
      'application',
      { client_secret: 'secret', [client.clockTolerance]: 0 },
      undefined,
      { execute: [client.allowInsecureRequests, client.enableNonRepudiationChecks] },
    );
    const directory = mkdtempSync(join(tmpdir(), 'credentials-'));
    using cleanup = { [Symbol.dispose]: () => rmSync(directory, { recursive: true, force: true }) };
    void cleanup;
    let storage = new BunSQLiteStorage(join(directory, 'sessions.sqlite'));
    using storageCleanup = { [Symbol.dispose]: () => storage[Symbol.dispose]() };
    void storageCleanup;
    using otherStorage = new BunSQLiteStorage(join(directory, 'sessions.sqlite'));
    let active = true;
    const options = {
      publicOrigin: 'https://app.test',
      storage,
      workspaceId: 'workspace',
      cookieName: 'session',
      provider: Promise.resolve(configuration),
      resolveAccount: async ({ issuer, subject }: { issuer: string; subject: string }) =>
        `${issuer}:${subject}`,
      resolveMembership: async ({ workspaceId }: { workspaceId: string }) =>
        active ? { workspaceId } : null,
    };
    let first = createBrowserSignIn(options);
    const second = createBrowserSignIn({ ...options, storage: otherStorage });
    const host = async (service: typeof first) => {
      const applicationFetch = async (request: Request) => {
        const path = new URL(request.url).pathname;
        if (path.startsWith('/auth/')) return service.fetch(request);
        const session = await service.currentSession(request);
        if (!session)
          return path === '/api'
            ? Response.json({ error: 'unauthorized' }, { status: 401 })
            : service.startSignIn(request);
        return Response.json({ subjectId: session.subjectId, workspaceId: session.workspaceId });
      };
      if (!mounted) return { fetch: applicationFetch, dispose: async () => {} };
      const app = await createApplication({
        publicOrigin: options.publicOrigin,
        generation: {
          directory: '.',
          manifest: {
            version: 1,
            basePath: '',
            routing: { version: 1, nodes: [], routes: [] },
            client: { file: '', url: '', stylesheets: [], nodes: {} },
            server: { file: '', nodes: {} },
            routes: {},
            assets: [],
            outputs: [],
          },
        },
        registry: {
          manifest: { version: 1, nodes: [], routes: [] },
          nodes: [],
          Root: {} as never,
          render: () => ({ body: '', head: '' }),
        },
        mounts: { '/auth': () => service },
        hooks: {
          handle: ({ event, resolve }) =>
            event.url.pathname.startsWith('/auth/')
              ? resolve(event)
              : applicationFetch(event.request),
        },
      });
      return { fetch: app.fetch, dispose: app.dispose };
    };
    let firstHost = await host(first);
    const secondHost = await host(second);
    const fetchFirst = (request: Request) => firstHost.fetch(request);
    const fetchSecond = secondHost.fetch;
    await using hostCleanup = {
      async [Symbol.asyncDispose]() {
        await firstHost.dispose();
        await secondHost.dispose();
      },
    };
    void hostCleanup;
    const status = async (response: Promise<Response>) => {
      const result = await response;
      return result.status;
    };
    expect(await status(fetchFirst(new Request('https://app.test/api')))).toBe(401);
    expect(await status(fetchFirst(new Request('https://app.test/private')))).toBe(303);
    const start = async (destination = '/private?tab=1') => {
      const response = await fetchFirst(
        new Request(`https://app.test/auth/sign-in?returnTo=${encodeURIComponent(destination)}`),
      );
      const authorization = new URL(response.headers.get('location')!);
      expect(authorization.searchParams.get('code_challenge_method')).toBe('S256');
      expect(authorization.searchParams.get('code_challenge')).toBeTruthy();
      expect(authorization.searchParams.get('state')).toBeTruthy();
      expect(authorization.searchParams.get('nonce')).toBeTruthy();
      const issued = await fetch(authorization, { redirect: 'manual' });
      const callback = new URL(issued.headers.get('location')!);
      return {
        authorization,
        code: callback.searchParams.get('code')!,
        binding: response.headers.getSetCookie()[0].split(';')[0],
      };
    };
    const finish = async (
      attempt: Awaited<ReturnType<typeof start>>,
      state = attempt.authorization.searchParams.get('state')!,
    ) => {
      return fetchSecond(
        new Request(`https://app.test/auth/callback?code=${attempt.code}&state=${state}`, {
          headers: { cookie: attempt.binding },
        }),
      );
    };
    const one = await start();
    subject = 'second';
    const two = await start();
    expect(await status(finish(one, two.authorization.searchParams.get('state')!))).toBe(400);
    await firstHost.dispose();
    storage[Symbol.dispose]();
    storage = new BunSQLiteStorage(join(directory, 'sessions.sqlite'));
    first = createBrowserSignIn({ ...options, storage });
    firstHost = await host(first);
    const response = await finish(one);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('https://app.test/private?tab=1');
    expect(response.headers.getSetCookie()[0]).toContain('HttpOnly; SameSite=Lax');
    expect(response.headers.getSetCookie()[0]).toContain('Secure');
    const sessionCookie = response.headers.getSetCookie()[0].split(';')[0];
    const session = await second.currentSession(
      new Request('https://app.test/private', { headers: { cookie: sessionCookie } }),
    );
    expect(session?.subjectId).toBe(`${issuer}:first`);
    expect(session?.workspaceId).toBe('workspace');
    const pageResponse = await fetchSecond(
      new Request('https://app.test/private', { headers: { cookie: sessionCookie } }),
    );
    const page = await pageResponse.text();
    expect(JSON.parse(page)).toEqual({
      subjectId: `${issuer}:first`,
      workspaceId: 'workspace',
    });
    expect(page).not.toContain(sessionCookie.split('=')[1]);
    expect(page).not.toContain('upstream-secret');
    const binding = await second.consentBinding(
      new Request('https://app.test/', { headers: { cookie: sessionCookie } }),
    );
    expect(binding).toBeTruthy();
    expect(binding).not.toBe(sessionCookie.split('=')[1]);
    expect(page).not.toContain(binding!);
    expect(await status(finish(one))).toBe(400);
    subject = 'second';
    const secondResponse = await finish(two);
    expect(secondResponse.status).toBe(303);
    expect(await status(finish(two))).toBe(400);
    const secondCookie = secondResponse.headers.getSetCookie()[0].split(';')[0];
    const secondSession = await first.currentSession(
      new Request('https://app.test/', { headers: { cookie: secondCookie } }),
    );
    expect(secondSession?.subjectId).not.toBe(session?.subjectId);
    const sessionCount = async () => {
      let count = 0;
      for await (const ignored of storage.scan('browser-sign-in:session:session:')) {
        void ignored;
        count++;
      }
      return count;
    };
    expect(await sessionCount()).toBe(2);
    for (const invalid of ['nonce', 'issuer', 'signature', 'audience', 'subject', 'expiry']) {
      fault = invalid;
      const attempt = await start();
      expect(await status(finish(attempt))).toBe(400);
      expect(await sessionCount()).toBe(2);
    }
    fault = '';
    const attempt = await start('https://evil.test/');
    expect(await status(finish(attempt, 'invalid_state_that_is_long_enough'))).toBe(400);
    expect(await sessionCount()).toBe(2);
    const safeRedirect = await finish(attempt);
    expect(safeRedirect.headers.get('location')).toBe('https://app.test/');
    const write = (origin: string, csrf: string) =>
      new Request('https://app.test/auth/sign-out', {
        method: 'POST',
        headers: { cookie: sessionCookie, origin, 'x-csrf-token': csrf },
      });
    expect(await status(fetchSecond(write('https://evil.test', session!.csrfToken)))).toBe(403);
    expect(await status(fetchSecond(write('https://app.test', 'wrong')))).toBe(403);
    expect(
      await first.currentSession(
        new Request('https://app.test/', { headers: { cookie: sessionCookie } }),
      ),
    ).not.toBeNull();
    const signout = await fetchSecond(write('https://app.test', session!.csrfToken));
    expect(signout.status).toBe(303);
    expect(signout.headers.getSetCookie()[0]).toContain('Max-Age=0');
    expect(
      await first.currentSession(
        new Request('https://app.test/', { headers: { cookie: sessionCookie } }),
      ),
    ).toBeNull();
    expect(
      await second.currentSession(
        new Request('https://app.test/', { headers: { cookie: sessionCookie } }),
      ),
    ).toBeNull();
    active = false;
    expect(
      await status(
        fetchFirst(new Request('https://app.test/api', { headers: { cookie: secondCookie } })),
      ),
    ).toBe(401);
    expect(
      await second.currentSession(
        new Request('https://app.test/', { headers: { cookie: secondCookie } }),
      ),
    ).toBeNull();
    expect(
      await status(
        fetchSecond(new Request('https://app.test/api', { headers: { cookie: secondCookie } })),
      ),
    ).toBe(401);
    for await (const [key, value] of storage.scan('browser-sign-in:')) {
      const record = key + new TextDecoder().decode(value);
      expect(record).not.toContain(secondCookie.split('=')[1]);
      expect(record).not.toContain('upstream-secret');
    }
  });
}

const githubOrigin = 'https://app.test';
const accessToken = 'gho_upstream_access_token';

type GithubFault = {
  tokenStatus?: number;
  tokenBody?: unknown;
  userStatus?: number;
  userBody?: unknown;
  scope?: string | null;
  emails?: () => Response | Promise<Response>;
};

function githubSetup(
  options: {
    fault?: GithubFault;
    onRefused?: (request: Request, reason: 'account' | 'membership') => Response;
    email?: boolean;
    resolveAccount?: BrowserSignInOptions['resolveAccount'];
    resolveMembership?: (identity: {
      subjectId: string;
      workspaceId: string;
    }) => Promise<{ workspaceId: string } | null>;
  } = {},
) {
  const fault: GithubFault = options.fault ?? {};
  const calls: { url: string; method: string; headers: Record<string, string>; body: string }[] =
    [];
  const codes = new Map<string, string>();
  const githubFetch: client.CustomFetch = async (url, init) => {
    const body =
      typeof init.body === 'string'
        ? init.body
        : init.body instanceof URLSearchParams
          ? init.body.toString()
          : '';
    calls.push({
      url,
      method: init.method,
      headers: Object.fromEntries(new Headers(init.headers as HeadersInit).entries()),
      body,
    });
    if (url === 'https://github.com/login/oauth/access_token') {
      const form = new URLSearchParams(body);
      const challenge = codes.get(form.get('code') ?? '');
      const digestOfVerifier = await client.calculatePKCECodeChallenge(
        form.get('code_verifier') ?? '',
      );
      if (fault.tokenBody !== undefined)
        return Response.json(fault.tokenBody, { status: fault.tokenStatus ?? 200 });
      if (challenge !== digestOfVerifier)
        return Response.json({ error: 'bad_verification_code' }, { status: 200 });
      return Response.json({
        access_token: accessToken,
        token_type: 'bearer',
        ...(fault.scope === null ? {} : { scope: fault.scope ?? '' }),
      });
    }
    if (url === 'https://api.github.com/user') {
      if (fault.userStatus !== undefined && fault.userStatus >= 300)
        return Response.json({ message: 'nope' }, { status: fault.userStatus });
      return Response.json('userBody' in fault ? fault.userBody : { id: 4242, login: 'octocat' });
    }
    if (url.startsWith('https://api.github.com/user/emails') && fault.emails) return fault.emails();
    return new Response('Not Found', { status: 404 });
  };
  const storage = new MemoryStorage();
  const service = createBrowserSignIn({
    publicOrigin: githubOrigin,
    storage,
    workspaceId: 'workspace',
    cookieName: 'session',
    provider: github({
      clientId: 'github-client',
      clientSecret: 'github-secret',
      ...(options.email === undefined ? {} : { email: options.email }),
      fetch: githubFetch,
    }),
    resolveAccount: options.resolveAccount ?? (async ({ subject }) => `account-${subject}`),
    resolveMembership: options.resolveMembership ?? (async ({ workspaceId }) => ({ workspaceId })),
    ...(options.onRefused ? { onRefused: options.onRefused } : {}),
  });
  const start = async () => {
    const response = await service.fetch(
      new Request(`${githubOrigin}/auth/sign-in?returnTo=/next`),
    );
    const authorization = new URL(response.headers.get('location')!);
    const state = authorization.searchParams.get('state')!;
    codes.set(`code-${state}`, authorization.searchParams.get('code_challenge')!);
    return {
      response,
      authorization,
      state,
      code: `code-${state}`,
      cookie: response.headers.getSetCookie()[0].split(';')[0],
    };
  };
  const finish = (
    attempt: Awaited<ReturnType<typeof start>>,
    overrides: { state?: string; cookie?: string | null; path?: string; iss?: string } = {},
  ) => {
    const cookieHeader = overrides.cookie === undefined ? attempt.cookie : overrides.cookie;
    const issuer = overrides.iss === undefined ? '' : `&iss=${encodeURIComponent(overrides.iss)}`;
    return service.fetch(
      new Request(
        `${githubOrigin}${overrides.path ?? '/auth/callback'}?code=${attempt.code}&state=${overrides.state ?? attempt.state}${issuer}`,
        { headers: cookieHeader === null ? {} : { cookie: cookieHeader } },
      ),
    );
  };
  const sessionKeys = async () => {
    const keys: string[] = [];
    for await (const [key] of storage.scan('browser-sign-in:session:session:')) keys.push(key);
    return keys;
  };
  return { service, storage, calls, start, finish, sessionKeys, codes };
}

const rejected = async (response: Response) => {
  expect(response.status).toBe(400);
  expect(await response.text()).toBe('Invalid sign-in');
  return response.headers.getSetCookie();
};

test('github() is accepted as a provider and reports the account from the numeric identifier', async () => {
  const identities: { issuer: string; subject: string }[] = [];
  const { start, finish, service } = githubSetup({
    resolveAccount: async (identity) => {
      identities.push(identity);
      return 'account';
    },
  });
  const attempt = await start();
  const response = await finish(attempt);
  expect(response.status).toBe(303);
  expect(response.headers.get('location')).toBe('https://app.test/next');
  expect(identities).toEqual([{ issuer: 'https://github.com', subject: '4242' }]);
  const cookieValue = response.headers.getSetCookie()[0].split(';')[0];
  const session = await service.currentSession(
    new Request(githubOrigin, { headers: { cookie: cookieValue } }),
  );
  expect(session?.subjectId).toBe('account');
});

test('github sign-in redirects to GitHub with PKCE, without a nonce or an openid scope', async () => {
  const { start } = githubSetup();
  const { authorization, state } = await start();
  expect(`${authorization.origin}${authorization.pathname}`).toBe(
    'https://github.com/login/oauth/authorize',
  );
  expect(authorization.searchParams.get('client_id')).toBe('github-client');
  expect(authorization.searchParams.get('redirect_uri')).toBe('https://app.test/auth/callback');
  expect(authorization.searchParams.get('response_type')).toBe('code');
  expect(authorization.searchParams.get('state')).toBe(state);
  expect(authorization.searchParams.get('code_challenge')).toBeTruthy();
  expect(authorization.searchParams.get('code_challenge_method')).toBe('S256');
  expect(authorization.searchParams.has('nonce')).toBe(false);
  expect(authorization.searchParams.has('scope')).toBe(false);
  expect(authorization.search).not.toContain('openid');
});

for (const path of ['/auth/callback', '/callback']) {
  test(`github callback exchanges the code with the registered callback URI (${path})`, async () => {
    const { start, finish, calls } = githubSetup();
    const attempt = await start();
    const response = await finish(attempt, { path });
    expect(response.status).toBe(303);
    const exchange = calls.find(
      (call) => call.url === 'https://github.com/login/oauth/access_token',
    )!;
    expect(exchange.method).toBe('POST');
    const form = new URLSearchParams(exchange.body);
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(form.get('code')).toBe(attempt.code);
    expect(form.get('client_id')).toBe('github-client');
    expect(form.get('client_secret')).toBe('github-secret');
    expect(form.get('redirect_uri')).toBe('https://app.test/auth/callback');
    expect(form.get('code_verifier')).toBeTruthy();
    expect(await client.calculatePKCECodeChallenge(form.get('code_verifier')!)).toBe(
      attempt.authorization.searchParams.get('code_challenge')!,
    );
  });
}

test('github user lookup sends a bearer token, a User-Agent and the GitHub media type', async () => {
  const { start, finish, calls } = githubSetup();
  await finish(await start());
  const lookup = calls.find((call) => call.url === 'https://api.github.com/user')!;
  expect(lookup.method).toBe('GET');
  expect(lookup.headers.authorization).toBe(`Bearer ${accessToken}`);
  expect(lookup.headers['user-agent']).toBe('lostgradient-credentials');
  expect(lookup.headers.accept).toBe('application/vnd.github+json');
});

const githubFailures: [string, GithubFault][] = [
  ['the user API returns a non-2xx status', { userStatus: 500 }],
  ['the user API returns 404', { userStatus: 404 }],
  ['the user identifier is missing', { userBody: { login: 'octocat' } }],
  ['the user identifier is a string', { userBody: { id: '4242' } }],
  ['the user identifier is zero', { userBody: { id: 0 } }],
  ['the user identifier is negative', { userBody: { id: -5 } }],
  ['the user identifier is not an integer', { userBody: { id: 4242.5 } }],
  ['the user identifier is above the safe integer range', { userBody: { id: 2 ** 53 } }],
  ['the user response is not an object', { userBody: null }],
  [
    'the token endpoint answers 200 with an error body',
    { tokenBody: { error: 'bad_verification_code', error_description: 'secret detail' } },
  ],
  ['the token endpoint returns no access token', { tokenBody: { token_type: 'bearer' } }],
];
for (const [name, fault] of githubFailures) {
  test(`github sign-in fails closed when ${name}`, async () => {
    const { start, finish, sessionKeys } = githubSetup({ fault });
    const attempt = await start();
    const response = await finish(attempt);
    const cookies = await rejected(response);
    expect(
      cookies.some(
        (value) =>
          value.startsWith(`session_login_${attempt.state}=;`) && value.includes('Max-Age=0'),
      ),
    ).toBe(true);
    expect(cookies.some((value) => value.startsWith('session='))).toBe(false);
    expect(response.headers.get('location')).toBeNull();
    expect(await sessionKeys()).toEqual([]);
  });
}

// GitHub names itself in the callback by the issuer its authorization server metadata publishes.
test('github sign-in accepts the issuer GitHub sends and keeps the account issuer', async () => {
  const identities: { issuer: string; subject: string }[] = [];
  const { start, finish } = githubSetup({
    resolveAccount: async (identity) => {
      identities.push(identity);
      return 'account';
    },
  });
  const response = await finish(await start(), { iss: 'https://github.com/login/oauth' });
  expect(response.status).toBe(303);
  expect(identities).toEqual([{ issuer: 'https://github.com', subject: '4242' }]);
});

for (const iss of ['https://github.com', 'https://github.example/login/oauth']) {
  test(`github sign-in rejects the callback issuer "${iss}" before exchanging the code`, async () => {
    const { start, finish, sessionKeys, calls } = githubSetup();
    await rejected(await finish(await start(), { iss }));
    expect(calls).toEqual([]);
    expect(await sessionKeys()).toEqual([]);
  });
}

test('github sign-in rejects a wrong state', async () => {
  const { start, finish, sessionKeys } = githubSetup();
  const one = await start();
  const two = await start();
  await rejected(await finish(one, { state: two.state }));
  expect(await sessionKeys()).toEqual([]);
});

for (const [name, cookieFor] of [
  ['missing', () => null],
  ['mismatched', (attempt: { state: string }) => `session_login_${attempt.state}=wrong`],
] as const) {
  test(`github sign-in rejects a ${name} transaction cookie`, async () => {
    const { start, finish, sessionKeys } = githubSetup();
    const attempt = await start();
    await rejected(await finish(attempt, { cookie: cookieFor(attempt) }));
    expect(await sessionKeys()).toEqual([]);
  });
}

test('github sign-in rejects another transaction state cookie', async () => {
  const { start, finish, sessionKeys } = githubSetup();
  const one = await start();
  const two = await start();
  await rejected(await finish(one, { cookie: two.cookie }));
  expect(await sessionKeys()).toEqual([]);
});

test('github sign-in rejects a replayed callback', async () => {
  const { start, finish, sessionKeys } = githubSetup();
  const attempt = await start();
  const first = await finish(attempt);
  expect(first.status).toBe(303);
  await rejected(await finish(attempt));
  expect(await sessionKeys()).toHaveLength(1);
});

test('github sign-in rejects an expired transaction', async () => {
  const { start, finish, sessionKeys } = githubSetup();
  const attempt = await start();
  setSystemTime(new Date(Date.now() + 601_000));
  try {
    await rejected(await finish(attempt));
  } finally {
    setSystemTime();
  }
  expect(await sessionKeys()).toEqual([]);
});

test('github sign-in rejects an account the application does not recognize', async () => {
  const { start, finish, sessionKeys } = githubSetup({ resolveAccount: async () => null });
  const attempt = await start();
  await rejected(await finish(attempt));
  expect(await sessionKeys()).toEqual([]);
});

test('github sign-in rejects an account without membership', async () => {
  const { start, finish, sessionKeys } = githubSetup({ resolveMembership: async () => null });
  const attempt = await start();
  await rejected(await finish(attempt));
  expect(await sessionKeys()).toEqual([]);
});

test('github access token never reaches storage, cookies, redirects or bodies', async () => {
  const { start, finish, storage } = githubSetup();
  const attempt = await start();
  const response = await finish(attempt);
  expect(response.status).toBe(303);
  const visible = [
    attempt.response.headers.get('location'),
    ...attempt.response.headers.getSetCookie(),
    response.headers.get('location'),
    ...response.headers.getSetCookie(),
    await response.text(),
  ].join('\n');
  expect(visible).not.toContain(accessToken);
  expect(visible).not.toContain('github-secret');
  let scanned = 0;
  for await (const [key, value] of storage.scan('')) {
    scanned++;
    expect(key + new TextDecoder().decode(value)).not.toContain(accessToken);
    expect(key + new TextDecoder().decode(value)).not.toContain('github-secret');
  }
  expect(scanned).toBeGreaterThan(0);
});

const primaryEmail = { email: 'octocat@example.test', primary: true, verified: true };
const answer =
  (body: unknown, status = 200) =>
  () =>
    Response.json(body, { status });
const githubEmails: [string, GithubFault, GithubEmail][] = [
  [
    'the primary address is verified',
    {
      scope: 'user:email',
      emails: answer([
        { email: 'other@example.test', primary: false, verified: true },
        primaryEmail,
      ]),
    },
    { status: 'verified', address: 'octocat@example.test' },
  ],
  [
    'the token names no scope and the request succeeds',
    { scope: null, emails: answer([primaryEmail]) },
    { status: 'verified', address: 'octocat@example.test' },
  ],
  [
    'a wider scope was granted',
    { scope: 'repo,user', emails: answer([primaryEmail]) },
    { status: 'verified', address: 'octocat@example.test' },
  ],
  [
    'the primary address is unverified',
    {
      scope: 'user:email',
      emails: answer([
        { ...primaryEmail, verified: false },
        { email: 'other@example.test', primary: false, verified: true },
      ]),
    },
    { status: 'none' },
  ],
  ['GitHub lists no address', { scope: 'user:email', emails: answer([]) }, { status: 'none' }],
  ['the scope was not granted', { scope: '', emails: answer([primaryEmail]) }, { status: 'none' }],
  [
    'GitHub answers 503',
    { scope: 'user:email', emails: answer({ message: 'nope' }, 503) },
    { status: 'unreadable' },
  ],
  [
    'GitHub answers something other than a list',
    { scope: 'user:email', emails: answer({ email: 'octocat@example.test' }) },
    { status: 'unreadable' },
  ],
  [
    'GitHub answers something other than JSON',
    { scope: 'user:email', emails: () => new Response('<html>') },
    { status: 'unreadable' },
  ],
  [
    'the primary entry holds no address',
    { scope: 'user:email', emails: answer([{ primary: true, verified: true }]) },
    { status: 'unreadable' },
  ],
  [
    'the request times out',
    {
      scope: 'user:email',
      emails: () => Promise.reject(new DOMException('timed out', 'TimeoutError')),
    },
    { status: 'unreadable' },
  ],
];

for (const [name, fault, email] of githubEmails) {
  test(`github({ email: true }) signs in and reports the address when ${name}`, async () => {
    const received: unknown[][] = [];
    const { start, finish, storage, calls } = githubSetup({
      email: true,
      fault,
      resolveAccount: async (...details) => {
        received.push(details);
        return 'account';
      },
    });
    const attempt = await start();
    expect(attempt.authorization.searchParams.get('scope')).toBe('user:email');
    const response = await finish(attempt);
    expect(response.status).toBe(303);
    expect(received).toEqual([
      [
        { issuer: 'https://github.com', subject: '4242' },
        { login: 'octocat', email },
      ],
    ]);
    expect(calls.some((call) => call.url.includes('/user/emails'))).toBe(fault.scope !== '');
    for await (const [key, value] of storage.scan(''))
      expect(key + new TextDecoder().decode(value)).not.toContain('octocat@example.test');
  });
}

test('the email request gives up after five seconds, and no other request does', async () => {
  const timeout = spyOn(AbortSignal, 'timeout');
  try {
    const { start, finish } = githubSetup({
      email: true,
      fault: { scope: 'user:email', emails: answer([primaryEmail]) },
    });
    const response = await finish(await start());
    expect(response.status).toBe(303);
    const waits = timeout.mock.calls.map(([milliseconds]) => milliseconds);
    expect(waits.filter((milliseconds) => milliseconds === 5_000)).toHaveLength(1);
    expect(waits.length).toBeGreaterThan(1);
  } finally {
    timeout.mockRestore();
  }
});

for (const email of [undefined, false]) {
  test(`github sign-in asks for no address with email: ${email}`, async () => {
    const received: unknown[][] = [];
    const { start, finish, calls } = githubSetup({
      ...(email === undefined ? {} : { email }),
      fault: { scope: 'user:email', emails: answer([primaryEmail]) },
      resolveAccount: async (...details) => {
        received.push(details);
        return 'account';
      },
    });
    const attempt = await start();
    expect(attempt.authorization.searchParams.get('scope')).toBeNull();
    const response = await finish(attempt);
    expect(response.status).toBe(303);
    expect(received).toEqual([
      [{ issuer: 'https://github.com', subject: '4242' }, { login: 'octocat' }],
    ]);
    expect(calls.some((call) => call.url.includes('/user/emails'))).toBe(false);
  });
}

test('the transaction shape is unchanged on the github path', async () => {
  const { start, storage } = githubSetup();
  const attempt = await start();
  const raw = await storage.get(`browser-sign-in:session:transaction:${attempt.state}`);
  const transaction = JSON.parse(new TextDecoder().decode(raw!));
  expect(Object.keys(transaction).toSorted()).toEqual([
    'binding',
    'expires',
    'nonce',
    'returnTo',
    'verifier',
  ]);
});

async function signedInSessionCookie(setup: ReturnType<typeof githubSetup>) {
  const response = await setup.finish(await setup.start());
  expect(response.status).toBe(303);
  return response.headers.getSetCookie()[0].split(';')[0];
}

test("a character beside the session cookie's name makes it another cookie", async () => {
  const setup = githubSetup();
  const cookie = await signedInSessionCookie(setup);
  const subject = async (header: string) => {
    const session = await setup.service.currentSession(
      new Request(githubOrigin, { headers: { cookie: header } }),
    );
    return session?.subjectId;
  };
  expect(await subject(`a=1;  \t${cookie} \t`)).toBe('account-4242');
  expect(await subject(`\u00a0${cookie}`)).toBeUndefined();
  expect(await subject(`\u00a0session=other; ${cookie}`)).toBe('account-4242');
});

const grantPrincipal = async () => ({ delegableScopes: ['read'], label: 'owner' });

test('oauthIdentity gives each session the tenant that tenantFor returns for its account', async () => {
  let next = 0;
  const setup = githubSetup({ resolveAccount: async () => `account-${++next}` });
  const asked: string[] = [];
  const identity = setup.service.oauthIdentity({ usesStorage: () => true }, grantPrincipal, {
    tenantFor: (account) => {
      asked.push(account);
      return `tenant-of-${account}`;
    },
  });
  const first = await signedInSessionCookie(setup);
  const second = await signedInSessionCookie(setup);
  const sessionFor = (cookie: string) =>
    identity.session(new Request(githubOrigin, { headers: { cookie } }));
  const firstSession = await sessionFor(first);
  const secondSession = await sessionFor(second);
  const firstAgain = await sessionFor(first);
  expect(firstSession?.tenant).toBe('tenant-of-account-1');
  expect(secondSession?.tenant).toBe('tenant-of-account-2');
  expect(firstAgain?.subject).toBe('account-1');
  expect(asked).toEqual(['account-1', 'account-2', 'account-1']);
});

test('oauthIdentity accepts an asynchronous tenantFor', async () => {
  const setup = githubSetup();
  const identity = setup.service.oauthIdentity({ usesStorage: () => true }, grantPrincipal, {
    tenantFor: async (account) => `async-${account}`,
  });
  const cookie = await signedInSessionCookie(setup);
  const session = await identity.session(new Request(githubOrigin, { headers: { cookie } }));
  expect(session?.tenant).toBe('async-account-4242');
});

test('oauthIdentity keeps the workspaceId tenant when tenantFor is absent', async () => {
  const setup = githubSetup();
  const identity = setup.service.oauthIdentity({ usesStorage: () => true }, grantPrincipal);
  const cookie = await signedInSessionCookie(setup);
  const session = await identity.session(new Request(githubOrigin, { headers: { cookie } }));
  expect(session?.tenant).toBe('workspace');
  expect(session?.subject).toBe('account-4242');
});

test('principalForGrant keeps the principal type the caller supplied, with no cast', async () => {
  const setup = githubSetup();
  const identity = setup.service.oauthIdentity({ usesStorage: () => true }, grantPrincipal);
  const principal = await identity.principalForGrant({ subject: 'account', tenant: 'workspace' });
  expectTypeOf(principal).toEqualTypeOf<{ delegableScopes: string[]; label: string } | null>();
  const label: string | undefined = principal?.label;
  expect(label).toBe('owner');
});

const refusals = [
  ['account', { resolveAccount: async () => null }],
  ['membership', { resolveMembership: async () => null }],
] as const;

for (const [reason, setupOptions] of refusals) {
  test(`onRefused builds the response for a ${reason} refusal and still clears the cookie`, async () => {
    const seen: string[] = [];
    const { start, finish, sessionKeys } = githubSetup({
      ...setupOptions,
      onRefused: (request, why) => {
        seen.push(`${why} ${new URL(request.url).pathname}`);
        return new Response('Not invited', { status: 403, headers: { 'x-refused': why } });
      },
    });
    const attempt = await start();
    const response = await finish(attempt);
    expect(response.status).toBe(403);
    expect(await response.text()).toBe('Not invited');
    expect(response.headers.get('x-refused')).toBe(reason);
    expect(seen).toEqual([`${reason} /auth/callback`]);
    const cookies = response.headers.getSetCookie();
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toContain(`${attempt.cookie.split('=')[0]}=;`);
    expect(cookies[0]).toContain('Max-Age=0');
    expect(await sessionKeys()).toEqual([]);
  });

  test(`a ${reason} refusal without onRefused keeps the generic 400 and clears the cookie`, async () => {
    const { start, finish, sessionKeys } = githubSetup(setupOptions);
    const cookies = await rejected(await finish(await start()));
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toContain('Max-Age=0');
    expect(await sessionKeys()).toEqual([]);
  });
}

test('onRefused is not called for any other refusal', async () => {
  const seen: string[] = [];
  const onRefused = (_request: Request, why: string) => {
    seen.push(why);
    return new Response('Not invited', { status: 403 });
  };
  const { start, finish } = githubSetup({ onRefused });
  const attempt = await start();
  await rejected(await finish(attempt, { state: 'x'.repeat(30) }));
  await rejected(await finish(attempt, { cookie: null }));
  const tokenFault = githubSetup({ onRefused, fault: { tokenStatus: 500, tokenBody: {} } });
  await rejected(await tokenFault.finish(await tokenFault.start()));
  const first = await finish(attempt);
  expect(first.status).toBe(303);
  await rejected(await finish(attempt));
  expect(seen).toEqual([]);
});

const githubSubject = { issuer: 'https://github.com', subject: '4242' };

/** Signs in once for each user record and returns what `resolveAccount` received each time. */
async function githubSignIns(
  userBodies: unknown[],
  options: { email?: boolean; fault?: GithubFault } = {},
) {
  const received: unknown[][] = [];
  const fault: GithubFault = { ...options.fault };
  const setup = githubSetup({
    ...(options.email === undefined ? {} : { email: options.email }),
    fault,
    resolveAccount: async (...details) => {
      received.push(details);
      return 'account';
    },
  });
  for (const userBody of userBodies) {
    fault.userBody = userBody;
    const response = await setup.finish(await setup.start());
    expect(response.status).toBe(303);
  }
  return { ...setup, received };
}

test("github reports the account's current login at every sign-in, to the same account", async () => {
  const { received, storage, calls } = await githubSignIns([
    { id: 4242, login: 'octocat' },
    { id: 4242, login: 'renamed-octocat' },
  ]);
  expect(received).toStrictEqual([
    [githubSubject, { login: 'octocat' }],
    [githubSubject, { login: 'renamed-octocat' }],
  ]);
  expect(calls.filter((call) => call.url === 'https://api.github.com/user')).toHaveLength(2);
  expect(calls.some((call) => call.url.includes('/user/emails'))).toBe(false);
  for await (const [key, value] of storage.scan(''))
    expect(key + new TextDecoder().decode(value)).not.toContain('octocat');
});

const unusableLogins: [string, Record<string, unknown>][] = [
  ['missing', {}],
  ['null', { login: null }],
  ['a number', { login: 4242 }],
  ['an empty string', { login: '' }],
  ['over 255 characters', { login: 'a'.repeat(256) }],
];
for (const [name, record] of unusableLogins) {
  for (const email of [false, true]) {
    test(`github sign-in leaves out a login that is ${name} (email: ${email})`, async () => {
      const { received } = await githubSignIns([{ id: 4242, ...record }], {
        email,
        fault: { scope: 'user:email', emails: answer([primaryEmail]) },
      });
      expect(received).toStrictEqual([
        [
          githubSubject,
          email ? { email: { status: 'verified', address: 'octocat@example.test' } } : {},
        ],
      ]);
    });
  }
}

test('github reports a login of 255 characters', async () => {
  const login = 'a'.repeat(255);
  const { received } = await githubSignIns([{ id: 4242, login }]);
  expect(received).toStrictEqual([[githubSubject, { login }]]);
});

for (const [name, emails, email] of [
  ['is verified', answer([primaryEmail]), { status: 'verified', address: 'octocat@example.test' }],
  ['cannot be read', answer({ message: 'nope' }, 503), { status: 'unreadable' }],
] as const) {
  test(`github reports the login beside an address that ${name}`, async () => {
    const { received } = await githubSignIns([{ id: 4242, login: 'octocat' }], {
      email: true,
      fault: { scope: 'user:email', emails },
    });
    expect(received).toStrictEqual([[githubSubject, { login: 'octocat', email }]]);
  });
}

test('an application whose resolveAccount takes only the identity still signs in', async () => {
  const oneArgument = async (identity: { issuer: string; subject: string }) => identity.subject;
  const { start, finish, service } = githubSetup({ resolveAccount: oneArgument });
  const response = await finish(await start());
  expect(response.status).toBe(303);
  const cookieValue = response.headers.getSetCookie()[0].split(';')[0];
  const session = await service.currentSession(
    new Request(githubOrigin, { headers: { cookie: cookieValue } }),
  );
  expect(session?.subjectId).toBe('4242');
});

test('an OpenID Connect provider passes resolveAccount no second argument', async () => {
  const keys = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );
  const jwk = await crypto.subtle.exportKey('jwk', keys.publicKey);
  const issuer = 'https://identity.test';
  let nonce = '';
  const configuration = new client.Configuration(
    {
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      jwks_uri: `${issuer}/jwks`,
    },
    'application',
    'secret',
  );
  configuration[client.customFetch] = async (url) => {
    if (url === `${issuer}/jwks`)
      return Response.json({ keys: [{ ...jwk, kid: 'key', alg: 'RS256', use: 'sig' }] });
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: issuer, sub: 'person', aud: 'application', iat: now, exp: now + 600 };
    const payload = `${json({ alg: 'RS256', kid: 'key' })}.${json({ ...claims, nonce, login: 'octocat' })}`;
    const signature = await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      keys.privateKey,
      new TextEncoder().encode(payload),
    );
    return Response.json({
      access_token: 'upstream-secret',
      token_type: 'Bearer',
      id_token: `${payload}.${base64(new Uint8Array(signature))}`,
    });
  };
  const received: unknown[][] = [];
  const resolveAccount: BrowserSignInOptions['resolveAccount'] = async (...details) => {
    received.push(details);
    return 'account';
  };
  using storage = new MemoryStorage();
  const service = createBrowserSignIn({
    publicOrigin: githubOrigin,
    storage,
    workspaceId: 'workspace',
    cookieName: 'session',
    provider: Promise.resolve(configuration),
    resolveAccount,
    resolveMembership: async ({ workspaceId }) => ({ workspaceId }),
  });
  const started = await service.fetch(new Request(`${githubOrigin}/auth/sign-in`));
  const authorization = new URL(started.headers.get('location')!);
  nonce = authorization.searchParams.get('nonce')!;
  const response = await service.fetch(
    new Request(
      `${githubOrigin}/auth/callback?code=code&state=${authorization.searchParams.get('state')}`,
      { headers: { cookie: started.headers.getSetCookie()[0].split(';')[0] } },
    ),
  );
  expect(response.status).toBe(303);
  expect(received).toStrictEqual([[{ issuer, subject: 'person' }]]);
});
