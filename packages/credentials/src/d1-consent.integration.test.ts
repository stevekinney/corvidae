import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import * as client from 'openid-client';

type WorkerBindings = {
  dispatchFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
};
type WithWorker = <T>(
  options: {
    entry: string;
    d1Databases: string[];
    outboundService: (request: Request) => Promise<Response>;
  },
  callback: (bindings: WorkerBindings) => Promise<T>,
) => Promise<T>;

const workerdTestingPackage = '@lostgradient/workerd-testing';
const { withWorker } = (await import(workerdTestingPackage)) as { withWorker: WithWorker };
const entry = new URL('./workerd-d1-consent-fixture.ts', import.meta.url).pathname;
const origin = 'https://app.test';
const resource = `${origin}/mcp`;
const redirectUri = 'https://client.test/callback';
const verifier = 'a'.repeat(43);

// COR-2953: browser consent runs on D1, with its transaction cookie and second look at the session.
test('approves and denies browser consent on D1 under workerd with GitHub stubbed', async () => {
  const challenges = new Map<string, string>();
  const requests: string[] = [];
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
      const challenge = challenges.get(form.get('code') ?? '');
      if (
        !challenge ||
        (await client.calculatePKCECodeChallenge(form.get('code_verifier') ?? '')) !== challenge
      )
        return Response.json({ error: 'bad_verification_code' });
      return Response.json({ access_token: 'gho_d1', token_type: 'bearer', scope: '' });
    }
    if (url.origin === 'https://api.github.com' && url.pathname === '/user')
      return request.headers.get('authorization') === 'Bearer gho_d1'
        ? Response.json({ id: 4242, login: 'octocat' })
        : new Response('Unauthorized', { status: 401 });
    return new Response('Not Found', { status: 404 });
  };

  await withWorker({ entry, d1Databases: ['DB'], outboundService }, async ({ dispatchFetch }) => {
    const request = (path: string, init?: RequestInit) =>
      dispatchFetch(`${origin}${path}`, { ...init, redirect: 'manual' });
    const count = async (prefix: string) => {
      const response = await request(`/records?prefix=${prefix}`);
      const body = (await response.json()) as { total: number };
      return body.total;
    };

    const registration = await request('/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Connector',
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: 'none',
      }),
    });
    const registered = (await registration.json()) as { client_id: string };
    const parameters = new URLSearchParams({
      client_id: registered.client_id,
      redirect_uri: redirectUri,
      response_type: 'code',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      resource,
      scope: 'read',
      state: 'original-state',
    });
    const authorizationPath = `/oauth/authorize?${parameters}`;

    const start = await request(authorizationPath);
    expect(start.status, await start.clone().text()).toBe(303);
    const transactionCookie = start.headers.getSetCookie()[0].split(';')[0];
    const upstream = await outboundService(new Request(start.headers.get('location')!));
    expect(upstream.status).toBe(302);
    const callback = new URL(upstream.headers.get('location')!);
    const login = await request(callback.pathname + callback.search, {
      headers: { cookie: transactionCookie },
    });
    expect(login.status, await login.clone().text()).toBe(303);
    const cookie = login.headers.getSetCookie()[0].split(';')[0];

    const form = async () => {
      const response = await request(authorizationPath, { headers: { cookie } });
      expect(response.status).toBe(200);
      const html = await response.text();
      for (const value of ['Connector', resource, 'person', 'Read assets'])
        expect(html).toContain(value);
      return new URLSearchParams({
        transaction: /name="transaction" value="([^"]+)"/.exec(html)![1],
        csrf: /name="csrf" value="([^"]+)"/.exec(html)![1],
        client_id: registered.client_id,
      });
    };
    const submit = (fields: URLSearchParams, decision: string) =>
      request('/oauth/authorize', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams([...fields, ['decision', decision]]),
      });

    const denied = await submit(await form(), 'deny');
    expect(denied.status, await denied.clone().text()).toBe(302);
    const deniedUrl = new URL(denied.headers.get('location')!);
    expect(deniedUrl.origin + deniedUrl.pathname).toBe(redirectUri);
    expect(deniedUrl.searchParams.get('error')).toBe('access_denied');
    expect(deniedUrl.searchParams.get('state')).toBe('original-state');
    expect(deniedUrl.searchParams.has('code')).toBe(false);
    expect(await count('oauth:grant:')).toBe(0);
    expect(await count('oauth:code:')).toBe(0);

    const approved = await submit(await form(), 'approve');
    expect(approved.status, await approved.clone().text()).toBe(302);
    const approvedUrl = new URL(approved.headers.get('location')!);
    expect(approvedUrl.origin + approvedUrl.pathname).toBe(redirectUri);
    expect(approvedUrl.searchParams.get('state')).toBe('original-state');
    const code = approvedUrl.searchParams.get('code')!;
    expect(code).toBeTruthy();
    expect(await count('oauth:grant:')).toBe(1);

    const exchange = await request('/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: registered.client_id,
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        resource,
      }),
    });
    expect(exchange.status, await exchange.clone().text()).toBe(200);
    expect(((await exchange.json()) as { access_token: string }).access_token).toBeTruthy();
    expect(requests.every((value) => value.startsWith('https://'))).toBe(true);
  });
});

test('records when an API key was last used on D1 under workerd', async () => {
  const outboundService = async () => new Response('Not Found', { status: 404 });
  await withWorker({ entry, d1Databases: ['DB'], outboundService }, async ({ dispatchFetch }) => {
    const response = await dispatchFetch(`${origin}/keys/last-use`);
    expect(await response.json()).toEqual({
      before: null,
      verified: true,
      after: 1_000,
      afterRevoke: null,
    });
  });
});
