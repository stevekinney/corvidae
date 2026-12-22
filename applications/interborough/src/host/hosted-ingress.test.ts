/**
 * COR-2273: who a hosted host answers, on every way in. The outcome matrix is here; the member,
 * administrator and revoked cases over HTTP and on reconnect are in `host-remote.test.ts`, and the
 * refusals to start are in `workspace-transports.test.ts`.
 */
import type { WorkspaceCredential } from '@lostgradient/bureau';
import { AUTHORIZATION_SCOPES } from '@lostgradient/weft';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';

import { startHost } from './host.ts';
import {
  actorsFile,
  claims,
  closeHostedFixtures,
  fixtureHome,
  hostedAuthentication,
  hostedMembers,
  hostedVariables,
  IDENTITIES,
  keyServer,
  NOW,
  PRIVATE_SENTINEL,
  PUBLIC_ORIGIN,
  signingKey,
  signToken,
  startHostedHost,
  statusOf,
} from './hosted-access.test-support.ts';

afterEach(closeHostedFixtures);

type Fixture = Awaited<ReturnType<typeof startHostedHost>>;
type Caller = {
  readonly assertion: string | undefined;
  readonly headers?: Record<string, string>;
};

const callers: readonly [string, number, (fixture: Fixture) => Promise<Caller>][] = [
  ['a member', 200, async ({ token }) => ({ assertion: await token() })],
  [
    'a revoked member',
    403,
    async ({ token, members }) => {
      members.delete('member');
      return { assertion: await token() };
    },
  ],
  [
    'an unmapped identity',
    403,
    async ({ key }) => ({ assertion: await signToken(key, claims('unmapped-subject')) }),
  ],
  ['no token', 401, async () => ({ assertion: undefined })],
  [
    'an invalid token',
    401,
    async () => ({ assertion: await signToken(await signingKey('current'), claims()) }),
  ],
  [
    'an expired token',
    401,
    async ({ token, clock }) => {
      const assertion = await token();
      clock.time += 600_000;
      return { assertion };
    },
  ],
  [
    'a token whose key cannot be fetched',
    503,
    async ({ keys, clock }) => {
      keys.down = true;
      clock.time += 30_000;
      return { assertion: await signToken(await signingKey('rotated'), claims()) };
    },
  ],
  [
    'a spoofed header beside a valid token',
    403,
    async ({ token }) => ({
      assertion: await token(),
      headers: { 'X-Forwarded-User': 'administrator' },
    }),
  ],
  [
    "another person's address beside a valid token",
    403,
    async ({ token }) => ({
      assertion: await token(),
      headers: {
        'CF-ACCESS-AUTHENTICATED-USER-EMAIL': `${IDENTITIES.administrator}@example.com`,
      },
    }),
  ],
];

describe('the outcome of each identity on each way in', () => {
  test.each(callers)('%s is answered %d', async (_name, status, prepare) => {
    const fixture = await startHostedHost();
    const stream = await fixture.run('member');
    try {
      // A member's connection first, so the last row is a reconnection of an established stream.
      const established = await stream.attach(await fixture.token());
      expect(established.status).toBe(200);
      await established.body!.cancel();
      const caller = await prepare(fixture);
      const http = await fixture.request('/api/v1/principal', caller.assertion, {
        headers: caller.headers ?? {},
      });
      expect(http.status).toBe(status);
      const reconnected = await stream.attach(caller.assertion, {
        ...caller.headers,
        'last-event-id': '1',
      });
      expect(reconnected.status).toBe(status);
      await reconnected.body?.cancel();
    } finally {
      await stream.finish();
    }
  });

  test.each(callers.filter(([, status]) => status !== 200))(
    '%s cannot open a stream, and receives nothing (%d)',
    async (_name, status, prepare) => {
      const fixture = await startHostedHost();
      const stream = await fixture.run('member');
      try {
        const caller = await prepare(fixture);
        const response = await stream.attach(caller.assertion, caller.headers);
        expect(response.status).toBe(status);
        await stream.finish();
        expect(await response.text()).not.toContain(PRIVATE_SENTINEL);
      } finally {
        await stream.finish();
      }
    },
  );
});

describe('an open stream', () => {
  test.each([
    ['the token that opened it has expired', false],
    ['its token is still current', true],
  ])('delivers the result only while %s', async (_name, current) => {
    const fixture = await startHostedHost();
    const stream = await fixture.run('member');
    try {
      const response = await stream.attach(await fixture.token());
      const reader = response.body!.getReader();
      await reader.read();
      if (!current) fixture.clock.time += 600_000;
      await stream.finish();
      const decoder = new TextDecoder();
      let after = '';
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        after += decoder.decode(part.value, { stream: true });
      }
      expect(after.includes(PRIVATE_SENTINEL)).toBe(current);
    } finally {
      await stream.finish();
    }
  });
});

describe('every way in needs an identity', () => {
  test('answers 401 on every registered route and unmatched path without a token', async () => {
    const { host, request } = await startHostedHost();
    const paths = host.routeInventory.flatMap((entry) => {
      const [method = '', path = ''] = entry.key.split(' ');
      if (entry.pathPrefixes) return entry.pathPrefixes.map((prefix) => ['GET', prefix]);
      return [[method === '*' ? 'GET' : method, path.replaceAll(/:[a-z]+|\*/gi, 'x')]];
    });
    expect(paths.length).toBeGreaterThan(40);
    const unmatched = [
      ['GET', '/'],
      ['GET', '/anything'],
      ['POST', '/jsonrpc'],
      ['GET', '/bureau/a2a/x/.well-known/agent-card.json'],
    ];
    for (const [method = '', path = ''] of [...paths, ...unmatched]) {
      const response = await request(path, undefined, {
        method,
        headers: { origin: PUBLIC_ORIGIN },
      });
      expect({ method, path, status: response.status }).toEqual({ method, path, status: 401 });
    }
  });

  test('upgrades no WebSocket without a token', async () => {
    const { request } = await startHostedHost();
    const response = await request('/bureau/jsonrpc', undefined, {
      headers: {
        upgrade: 'websocket',
        connection: 'Upgrade',
        origin: PUBLIC_ORIGIN,
        'sec-websocket-version': '13',
        'sec-websocket-key': Buffer.from('sixteen-byte-key').toString('base64'),
      },
    });
    expect(response.status).toBe(401);
  });

  test('gives an administrator no deployment operation, though its scopes are complete', async () => {
    const { request, token } = await startHostedHost();
    const assertion = await token('administrator');
    expect(AUTHORIZATION_SCOPES.length).toBeGreaterThan(0);
    for (const [method, path] of [
      ['GET', '/api/runs'],
      ['GET', '/host/status'],
      ['GET', '/mcp'],
      ['GET', '/api/v1/workflows'],
      ['POST', '/host/api-keys/jsonrpc'],
      ['GET', '/host/storage'],
    ] as const) {
      const response = await request(path, assertion, {
        method,
        headers: { origin: PUBLIC_ORIGIN },
      });
      expect({ path, status: response.status }).toEqual({ path, status: 403 });
    }
  });
});

describe('the request a token arrives on', () => {
  test.each([
    ['the loopback address as its Host', { host: '127.0.0.1' }],
    ['another Host', { host: 'other.example.com' }],
    ['a foreign Origin', { origin: 'https://evil.example' }],
  ])('is refused with %s', async (_name, headers) => {
    const { request, token, host } = await startHostedHost();
    const sent =
      'host' in headers && headers.host === '127.0.0.1' ? { host: host.url.host } : headers;
    const answered = request('/api/v1/principal', await token(), { headers: sent });
    expect(await statusOf(answered)).toBe(403);
  });

  test('is refused with any header claiming an identity, in any letter case', async () => {
    const { request, token } = await startHostedHost();
    const assertion = await token();
    // One from each family of proxy that forwards an identity of its own.
    for (const name of [
      'Cf-Access-Authenticated-User-Id',
      'X-Forwarded-User',
      'X-AUTH-REQUEST-EMAIL',
      'Remote-User',
      'x-amzn-oidc-identity',
      'X-Goog-Authenticated-User-Email',
      'X-Interborough-Actor',
      // A second credential.
      'Authorization',
      'X-API-Key',
      'X-User',
      'X-WebAuth-User',
      'Tailscale-User-Login',
      'Tailscale-User-Name',
      'Tailscale-User-Profile-Pic',
    ]) {
      const answered = request('/api/v1/principal', assertion, { headers: { [name]: 'member' } });
      expect({ name, status: await statusOf(answered) }).toEqual({ name, status: 403 });
    }
  });

  test('that would change something is refused without the public Origin', async () => {
    const { request, token } = await startHostedHost();
    const assertion = await token();
    const call = (headers: Record<string, string>) =>
      statusOf(
        request('/bureau/jsonrpc', assertion, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'bureau.agents.list' }),
        }),
      );
    expect(await call({})).toBe(403);
    expect(await call({ origin: PUBLIC_ORIGIN })).toBe(200);
  });

  test("is admitted with the token holder's own address, in any letter case", async () => {
    const { request, token } = await startHostedHost();
    const response = await request('/api/v1/principal', await token(), {
      headers: {
        'Cf-Access-Authenticated-User-Email': `${IDENTITIES.member}@Example.COM`,
        origin: PUBLIC_ORIGIN,
      },
    });
    expect(response.status).toBe(200);
  });
});

describe('the member a token maps to', () => {
  test('is read after the signing keys, so a removal during the fetch is seen', async () => {
    let remove = () => {};
    const key = await signingKey('current');
    const fixture = await startHostedHost({
      accessIdentity: {
        now: () => Date.UTC(2026, 0, 15, 12),
        fetch: async () => {
          remove();
          return Response.json({ keys: [key.published] });
        },
      },
    });
    remove = () => fixture.members.delete('member');
    const response = await fixture.request('/api/v1/principal', await signToken(key, claims()));
    expect(response.status).toBe(403);
  });

  test('is looked up in the directory the host was started with', async () => {
    const { home, workspaceId } = await fixtureHome();
    const key = await signingKey('current');
    const authentication = hostedAuthentication(workspaceId, hostedMembers(workspaceId));
    const options = { workspaceAuthentication: authentication };
    const starting = startHost({
      ...options,
      environment: { INTERBOROUGH_HOME: home, ...hostedVariables(await actorsFile()) },
      workspaceId,
      port: 0,
      plugins: [],
      accessIdentity: { now: () => NOW, fetch: keyServer([key]).fetch },
    });
    // The caller changes its own object while the host opens.
    Object.assign(authentication, {
      workspace: { workspaceId, resolveMembership: async () => null },
    });
    const host = await starting;
    try {
      const response = await fetch(new URL('/api/v1/principal', host.url), {
        headers: {
          host: new URL(PUBLIC_ORIGIN).host,
          'cf-access-jwt-assertion': await signToken(key, claims()),
        },
      });
      expect(response.status).toBe(200);
    } finally {
      await host.close();
    }
  });

  test('may come from a directory that is an instance of a class', async () => {
    const { home, workspaceId } = await fixtureHome();
    const key = await signingKey('current');
    class Directory {
      readonly workspaceId = workspaceId;
      readonly #members = hostedMembers(workspaceId);
      async resolveMembership(credential: WorkspaceCredential) {
        return this.#members.get(credential.subject ?? '') ?? null;
      }
    }
    const host = await startHost({
      workspaceAuthentication: {
        ...hostedAuthentication(workspaceId, new Map()),
        workspace: new Directory(),
      },
      environment: { INTERBOROUGH_HOME: home, ...hostedVariables(await actorsFile()) },
      workspaceId,
      port: 0,
      plugins: [],
      accessIdentity: { now: () => NOW, fetch: keyServer([key]).fetch },
    });
    try {
      const answered = fetch(new URL('/api/v1/principal', host.url), {
        headers: {
          host: new URL(PUBLIC_ORIGIN).host,
          'cf-access-jwt-assertion': await signToken(key, claims()),
        },
      });
      expect(await statusOf(answered)).toBe(200);
    } finally {
      await host.close();
    }
  });

  test('is never another actor, whatever the directory answers', async () => {
    const { request, token, members } = await startHostedHost();
    members.set('member', members.get('administrator')!);
    expect(await statusOf(request('/api/v1/principal', await token()))).toBe(403);
  });

  test('is named by its actor, not by the subject or address of the token', async () => {
    const { request, token } = await startHostedHost();
    const response = await request('/api/v1/principal', await token());
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({ method: 'browser-session', subject: 'member' });
    expect(text).not.toContain('subject-of');
    expect(text).not.toContain('example.com');
  });

  test('is refused with 503 while the keys cannot be fetched', async () => {
    const { request, token } = await startHostedHost({
      accessIdentity: {
        now: () => Date.UTC(2026, 0, 15, 12),
        fetch: async () => new Response('down', { status: 500 }),
      },
      warn: () => {},
    });
    expect(await statusOf(request('/api/v1/principal', await token()))).toBe(503);
  });

  test('is never written with its token, subject or address to a log or a response', async () => {
    const written: string[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      spyOn(console, method).mockImplementation((...values: unknown[]) => {
        written.push(values.map((value) => Bun.inspect(value)).join(' '));
      }),
    );
    try {
      const { request, token, key, members } = await startHostedHost();
      const unmapped = await signToken(key, claims('unmapped-subject'));
      const valid = await token();
      for (const assertion of [valid, unmapped, `${valid}x`]) {
        const response = await request('/api/v1/principal', assertion);
        written.push(await response.text());
      }
      await request('/bureau/jsonrpc', valid, {
        method: 'POST',
        headers: { origin: PUBLIC_ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'bureau.agents.list' }),
      });
      members.delete('member');
      const revoked = await request('/api/v1/principal', valid);
      written.push(await revoked.text());
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    const everything = written.join('\n');
    for (const secret of ['eyJ', 'subject-of-', 'unmapped-subject', '@example.com'])
      expect(everything).not.toContain(secret);
  });
});

describe('without hosted mode', () => {
  test('answers the local owner on loopback, whatever an Access header says', async () => {
    const { home } = await fixtureHome();
    const host = await startHost({
      environment: { INTERBOROUGH_HOME: home },
      port: 0,
      plugins: [],
    });
    try {
      for (const headers of [
        {},
        {
          'cf-access-jwt-assertion': 'not-a-token',
          'cf-access-authenticated-user-email': 'someone@example.com',
          'x-forwarded-user': 'someone',
        },
      ]) {
        const response = await fetch(new URL('/api/v1/principal', host.url), { headers });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ workspace: { actorKind: 'local' } });
      }
    } finally {
      await host.close();
    }
  });
});
