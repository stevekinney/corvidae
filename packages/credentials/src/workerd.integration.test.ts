import { describe, expect, test } from 'bun:test';
import * as client from 'openid-client';
import { openIdService } from './fixtures/sign-in-services.test-support.ts';

type WorkerBindings = {
  dispatchFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
};
type WithWorker = <T>(
  options: { entry: string; outboundService: (request: Request) => Promise<Response> },
  callback: (bindings: WorkerBindings) => Promise<T>,
) => Promise<T>;

const workerdTestingPackage = '@lostgradient/workerd-testing';
const { withWorker } = (await import(workerdTestingPackage)) as {
  withWorker: WithWorker;
};
const entry = new URL('./workerd-fixture.ts', import.meta.url).pathname;
const encoder = new TextEncoder();
const base64 = (value: Uint8Array) => Buffer.from(value).toString('base64url');
const json = (value: unknown) => base64(encoder.encode(JSON.stringify(value)));
const cookie = (response: Response, name: string) =>
  response.headers
    .getSetCookie()
    .find((value) => value.startsWith(`${name}=`))
    ?.split(';', 1)[0];

test('runs API keys and browser sign-in in workerd', async () => {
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
  const codes = new Map<string, { challenge: string; nonce: string; redirect: string }>();
  const requests = new Set<string>();
  const outboundService = async (request: Request) => {
    const url = new URL(request.url);
    if (url.origin !== 'https://identity.test') return new Response('Not Found', { status: 404 });
    requests.add(url.pathname);
    if (url.pathname === '/.well-known/openid-configuration')
      return Response.json({
        issuer: 'https://identity.test',
        authorization_endpoint: 'https://identity.test/authorize',
        token_endpoint: 'https://identity.test/token',
        jwks_uri: 'https://identity.test/jwks',
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
      });
    if (url.pathname === '/jwks')
      return Response.json({ keys: [{ ...jwk, kid: 'identity-key', alg: 'RS256', use: 'sig' }] });
    if (url.pathname === '/authorize') {
      const code = crypto.randomUUID();
      const redirect = url.searchParams.get('redirect_uri')!;
      codes.set(code, {
        challenge: url.searchParams.get('code_challenge')!,
        nonce: url.searchParams.get('nonce')!,
        redirect,
      });
      const callback = new URL(redirect);
      callback.searchParams.set('code', code);
      callback.searchParams.set('state', url.searchParams.get('state')!);
      return Response.redirect(callback, 302);
    }
    if (url.pathname !== '/token') return new Response('Not Found', { status: 404 });
    const form = new URLSearchParams(await request.text());
    const grant = codes.get(form.get('code') ?? '');
    if (
      !grant ||
      form.get('redirect_uri') !== grant.redirect ||
      (await client.calculatePKCECodeChallenge(form.get('code_verifier') ?? '')) !== grant.challenge
    )
      return Response.json({ error: 'invalid_grant' }, { status: 400 });
    const now = Math.floor(Date.now() / 1000);
    const payload = `${json({ alg: 'RS256', kid: 'identity-key' })}.${json({
      iss: 'https://identity.test',
      sub: 'person',
      aud: 'credentials',
      iat: now,
      exp: now + 600,
      nonce: grant.nonce,
    })}`;
    const signature = await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      keys.privateKey,
      encoder.encode(payload),
    );
    return Response.json({
      access_token: 'provider-token',
      token_type: 'Bearer',
      id_token: `${payload}.${base64(new Uint8Array(signature))}`,
    });
  };

  await withWorker({ entry, outboundService }, async ({ dispatchFetch }) => {
    const issuedResponse = await dispatchFetch('https://credentials.test/keys/issue', {
      method: 'POST',
    });
    const issued = (await issuedResponse.json()) as {
      id: string;
      secret: string;
    };
    const verified = await dispatchFetch('https://credentials.test/protected', {
      headers: { 'x-api-key': issued.secret },
    });
    expect(verified.status).toBe(200);
    const revoked = await dispatchFetch(`https://credentials.test/keys/revoke?id=${issued.id}`, {
      method: 'POST',
    });
    expect(revoked.status).toBe(204);
    const rejected = await dispatchFetch('https://credentials.test/protected', {
      headers: { 'x-api-key': issued.secret },
    });
    expect(rejected.status).toBe(401);

    const signIn = await dispatchFetch(
      'https://credentials.test/auth/sign-in?returnTo=/protected',
      {
        redirect: 'manual',
      },
    );
    expect(signIn.status, await signIn.text()).toBe(303);
    const transactionCookie = signIn.headers.getSetCookie()[0].split(';', 1)[0];
    if (!transactionCookie) throw new Error('Missing sign-in transaction cookie');
    const authorization = await outboundService(new Request(signIn.headers.get('location')!));
    expect(authorization.status).toBe(302);
    const callback = authorization.headers.get('location')!;
    const signedIn = await dispatchFetch(callback, {
      headers: { cookie: transactionCookie },
      redirect: 'manual',
    });
    expect(signedIn.status).toBe(303);
    const sessionCookie = cookie(signedIn, 'credentials_session')!;
    const authenticated = await dispatchFetch('https://credentials.test/protected', {
      headers: { cookie: sessionCookie },
    });
    expect(authenticated.status).toBe(200);
    // Only a space or a tab around a cookie is ignored. A browser sends the rest as UTF-8.
    const onTheWire = (text: string) => Buffer.from(text).toString('latin1');
    const statusOf = async (header: string) => {
      const response = await dispatchFetch('https://credentials.test/protected', {
        headers: { cookie: header },
      });
      await response.text();
      return response.status;
    };
    expect(await statusOf(`a=1;  \t${sessionCookie}`)).toBe(200);
    for (const character of ['\u00a0', '\u2000', '\u3000', '\ufeff']) {
      const other = onTheWire(`${character}${sessionCookie}`);
      expect([character, await statusOf(other)]).toEqual([character, 401]);
      expect([character, await statusOf(`${other}; ${sessionCookie}`)]).toEqual([character, 200]);
    }
    // The byte 0xA0 alone, which is no UTF-8.
    expect(await statusOf(`\u00a0${sessionCookie}`)).toBe(401);
    expect(await statusOf(`\u00a0${sessionCookie}; ${sessionCookie}`)).toBe(200);
    expect(requests).toEqual(
      new Set(['/.well-known/openid-configuration', '/authorize', '/token', '/jwks']),
    );
  });
});

describe('AC17: providers in workerd', () => {
  test('signs in with Google', async () => {
    const issuer = 'https://accounts.google.com';
    const google = openIdService(issuer, { sub: '110169' });
    const outboundService = async (request: Request) =>
      google.fetch(request.url, {
        method: request.method,
        headers: Object.fromEntries(request.headers),
        body: await request.text(),
        redirect: 'manual',
      });

    await withWorker({ entry, outboundService }, async ({ dispatchFetch }) => {
      const provider = { 'x-provider': 'google' };
      const signIn = await dispatchFetch('https://credentials.test/auth/sign-in', {
        headers: provider,
        redirect: 'manual',
      });
      expect(signIn.status, await signIn.text()).toBe(303);
      const authorization = new URL(signIn.headers.get('location')!);
      expect(authorization.searchParams.get('scope')).toBe('openid email');
      const code = google.authorize(authorization);
      const state = authorization.searchParams.get('state');
      const signedIn = await dispatchFetch(
        `https://credentials.test/auth/callback?code=${code}&state=${state}`,
        {
          headers: { ...provider, cookie: signIn.headers.getSetCookie()[0].split(';', 1)[0] },
          redirect: 'manual',
        },
      );
      expect(signedIn.status).toBe(303);
      const authenticated = await dispatchFetch('https://credentials.test/protected', {
        headers: { ...provider, cookie: cookie(signedIn, 'credentials_google_session')! },
      });
      expect(authenticated.status).toBe(200);
      expect(google.requests.map(({ url }) => url)).toEqual([
        `${issuer}/.well-known/openid-configuration`,
        `${issuer}/token`,
        `${issuer}/jwks`,
      ]);
    });
  });

  test('signs in with GitHub end to end without network access', async () => {
    const challenges = new Map<string, string>();
    const requests: string[] = [];
    const tokenRequests: URLSearchParams[] = [];
    const userId = 4242;
    const outboundService = async (request: Request) => {
      const url = new URL(request.url);
      requests.push(`${url.origin}${url.pathname}`);
      if (url.origin === 'https://github.com' && url.pathname === '/login/oauth/authorize') {
        const code = crypto.randomUUID();
        challenges.set(code, url.searchParams.get('code_challenge')!);
        const callback = new URL(url.searchParams.get('redirect_uri')!);
        callback.searchParams.set('code', code);
        callback.searchParams.set('state', url.searchParams.get('state')!);
        return Response.redirect(callback, 302);
      }
      if (url.origin === 'https://github.com' && url.pathname === '/login/oauth/access_token') {
        const form = new URLSearchParams(await request.text());
        tokenRequests.push(form);
        const challenge = challenges.get(form.get('code') ?? '');
        if (
          !challenge ||
          (await client.calculatePKCECodeChallenge(form.get('code_verifier') ?? '')) !== challenge
        )
          return Response.json({ error: 'bad_verification_code' });
        return Response.json({ access_token: 'gho_workerd', token_type: 'bearer', scope: '' });
      }
      if (url.origin === 'https://api.github.com' && url.pathname === '/user')
        return request.headers.get('authorization') === 'Bearer gho_workerd' &&
          request.headers.get('user-agent')
          ? Response.json({ id: userId, login: 'octocat' })
          : new Response('Unauthorized', { status: 401 });
      return new Response('Not Found', { status: 404 });
    };

    await withWorker({ entry, outboundService }, async ({ dispatchFetch }) => {
      const github = { 'x-provider': 'github' };
      const begin = async () => {
        const signIn = await dispatchFetch(
          'https://credentials.test/auth/sign-in?returnTo=/protected',
          { headers: github, redirect: 'manual' },
        );
        expect(signIn.status, await signIn.text()).toBe(303);
        const transactionCookie = signIn.headers.getSetCookie()[0].split(';', 1)[0];
        const authorization = new URL(signIn.headers.get('location')!);
        expect(`${authorization.origin}${authorization.pathname}`).toBe(
          'https://github.com/login/oauth/authorize',
        );
        const issued = await outboundService(new Request(authorization));
        expect(issued.status).toBe(302);
        return { transactionCookie, callback: issued.headers.get('location')! };
      };

      const good = await begin();
      expect(new URL(good.callback).pathname).toBe('/auth/callback');
      const signedIn = await dispatchFetch(good.callback, {
        headers: { ...github, cookie: good.transactionCookie },
        redirect: 'manual',
      });
      expect(signedIn.status).toBe(303);
      const sessionCookie = cookie(signedIn, 'credentials_github_session')!;
      const authenticated = await dispatchFetch('https://credentials.test/protected', {
        headers: { ...github, cookie: sessionCookie },
      });
      expect(authenticated.status).toBe(200);
      expect(JSON.stringify(await authenticated.json())).not.toContain('gho_workerd');
      expect(tokenRequests).toHaveLength(1);
      expect(tokenRequests[0].get('client_secret')).toBe('github-secret');

      const bad = await begin();
      const form = new URL(bad.callback);
      // Swap in a code issued for a different challenge so the stub rejects the verifier.
      const other = await begin();
      form.searchParams.set('code', new URL(other.callback).searchParams.get('code')!);
      const failed = await dispatchFetch(form.href, {
        headers: { ...github, cookie: bad.transactionCookie },
        redirect: 'manual',
      });
      expect(failed.status).toBe(400);
      expect(cookie(failed, 'credentials_github_session')).toBeUndefined();
      expect(requests.every((request) => request.startsWith('https://'))).toBe(true);
    });
  });
});

test("reports GitHub's login to the application in workerd", async () => {
  const outboundService = async (request: Request) => {
    const url = new URL(request.url);
    if (url.pathname === '/login/oauth/access_token')
      return Response.json({ access_token: 'gho_workerd', token_type: 'bearer', scope: '' });
    if (url.origin === 'https://api.github.com' && url.pathname === '/user')
      return Response.json({ id: 4242, login: 'octocat' });
    return new Response('Not Found', { status: 404 });
  };

  await withWorker({ entry, outboundService }, async ({ dispatchFetch }) => {
    const github = { 'x-provider': 'github' };
    const signIn = await dispatchFetch('https://credentials.test/auth/sign-in', {
      headers: github,
      redirect: 'manual',
    });
    expect(signIn.status, await signIn.text()).toBe(303);
    const state = new URL(signIn.headers.get('location')!).searchParams.get('state');
    const signedIn = await dispatchFetch(
      `https://credentials.test/auth/callback?code=code&state=${state}`,
      {
        headers: { ...github, cookie: signIn.headers.getSetCookie()[0].split(';', 1)[0] },
        redirect: 'manual',
      },
    );
    expect(signedIn.status).toBe(303);
    const contact = await dispatchFetch('https://credentials.test/contact');
    expect(await contact.json()).toEqual({ login: 'octocat' });
  });
});
