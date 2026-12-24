/**
 * OpenRouter sign-in (COR-3280): every row of the README's outcome table, over the real outbound
 * credential operations, counting exchange requests and writes.
 */
import { createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';

import { createOutboundCredentials } from '@lostgradient/credentials/outbound';
import { createExampleConnectionHost } from '@lostgradient/model-connections/testing';

import { createOpenRouterConnection } from '../src/connection.ts';
import { createOpenRouterSignIn, type OpenRouterSignInFailureCode } from '../src/sign-in.ts';
import { openRouterPlainResponse } from './openrouter-fixtures.ts';

const OWNER = { ownerId: 'user-1', workspaceId: 'workspace-1' };
const REDIRECT = 'https://app.example/openrouter/callback?tab=models';
const CODE = 'canary-authorization-code';
const KEY = 'sk-or-v1-canary-key';

function harness() {
  let time = 1_000;
  const records = new Map<string, { value: unknown; revision: string }>();
  let revisions = 0;
  const store = {
    /** Active keys written. */
    writes: 0,
    failWrites: false,
    failPending: false,
    /** Once set, the next active write lands and then the whole store is down. */
    downAfterWrite: false,
    down: false,
    read: async (key: string) => {
      if (store.down) throw new Error(KEY);
      return records.get(key);
    },
    write: async (key: string, value: unknown, expected: string | undefined) => {
      if (store.down) throw new Error(KEY);
      if (records.get(key)?.revision !== expected) {
        return { ok: false as const, reason: 'conflict' as const };
      }
      const active = (value as { state: string }).state === 'active';
      if (active) store.writes += 1;
      const revision = String((revisions += 1));
      records.set(key, { value, revision });
      // The worst failed write: it landed, and the answer was lost.
      if (active && store.failWrites) throw new Error(KEY);
      if (active && store.downAfterWrite) {
        store.down = true;
        throw new Error(KEY);
      }
      return { ok: true as const, revision };
    },
  };
  const entries = new Map<string, { value: unknown; expiresAt: number }>();
  const pending = {
    savePending: async (state: string, value: unknown, expiresAt: number) => {
      if (store.failPending) throw new Error('down');
      entries.set(state, { value: structuredClone(value), expiresAt });
    },
    takePending: (state: string) => {
      const entry = entries.get(state);
      entries.delete(state);
      return Promise.resolve(entry && entry.expiresAt > time ? entry.value : undefined);
    },
  };
  const exchanges: { url: string; body: Record<string, string>; redirect: unknown }[] = [];
  let respond: () => Response | Promise<Response> = () =>
    Response.json({ key: KEY, user_id: 'or-user-1' });
  const credentials = createOutboundCredentials({
    store,
    resolveGrant: async (scope) => scope,
  });
  const signIn = createOpenRouterSignIn({
    pending,
    credentials,
    now: () => time,
    fetch: async (url, init) => {
      exchanges.push({
        url,
        body: JSON.parse(init!.body as string) as Record<string, string>,
        redirect: init!.redirect,
      });
      return respond();
    },
  });

  async function begin(owner = OWNER) {
    const started = await signIn.begin({ ...owner, redirectUri: REDIRECT });
    if (!started.ok) throw new Error(started.code);
    const url = new URL(started.authorizationUrl);
    const state = url.searchParams.get('state')!;
    return {
      ...started,
      url,
      state,
      callback: `${REDIRECT}&code=${CODE}&state=${state}`,
      scope: { ...owner, provider: 'openrouter', connectionId: started.connectionId },
    };
  }

  /** The key a connection can use now, or why it cannot. */
  async function usable(connectionId: string) {
    const outcome = await credentials.withCredential(
      { ...OWNER, provider: 'openrouter', connectionId },
      async (secret) => secret,
    );
    return outcome.ok ? outcome.value : outcome.code;
  }

  return {
    signIn,
    store,
    pending: entries,
    exchanges,
    records,
    credentials,
    begin,
    usable,
    complete: (callbackUrl: string, owner = OWNER) => signIn.complete({ ...owner, callbackUrl }),
    answer: (next: () => Response | Promise<Response>) => (respond = next),
    advance: (milliseconds: number) => (time += milliseconds),
  };
}

const failed = (code: OpenRouterSignInFailureCode) => ({ ok: false, code }) as const;

describe('a PKCE sign-in', () => {
  it('begins with an S256 challenge and no write', async () => {
    const host = harness();
    const started = await host.begin();

    expect(started.url.origin + started.url.pathname).toBe('https://openrouter.ai/auth');
    expect(started.url.searchParams.get('callback_url')).toBe(REDIRECT);
    expect(started.url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(started.expiresAt).toBe(601_000);
    expect(host.exchanges).toEqual([]);
    expect(host.store.writes).toBe(0);
  });

  it('exchanges once and stores one metered key', async () => {
    const host = harness();
    const started = await host.begin();
    const result = await host.complete(started.callback);

    expect(result).toEqual({
      ok: true,
      connectionId: started.connectionId,
      auth: 'api-key',
      billing: 'api-key',
      userId: 'or-user-1',
    });
    expect(JSON.stringify(result)).not.toMatch(/canary/);
    expect(host.exchanges).toHaveLength(1);
    const [exchange] = host.exchanges;
    expect(exchange!.url).toBe('https://openrouter.ai/api/v1/auth/keys');
    expect(exchange!.redirect).toBe('manual');
    expect(exchange!.body['code']).toBe(CODE);
    expect(exchange!.body['code_challenge_method']).toBe('S256');
    const digest = new Bun.CryptoHasher('sha256')
      .update(exchange!.body['code_verifier']!)
      .digest('base64url');
    expect(digest).toBe(started.url.searchParams.get('code_challenge')!);
    expect(host.store.writes).toBe(1);
    expect(await host.usable(started.connectionId)).toBe(KEY);
  });

  it.each([
    ['one after the other', false],
    ['at once', true],
  ])('takes duplicate callbacks %s for one exchange and one value', async (_name, together) => {
    const host = harness();
    const started = await host.begin();
    const attempt = () => host.complete(started.callback);
    const results = together
      ? await Promise.all([attempt(), attempt(), attempt()])
      : [await attempt(), await attempt(), await attempt()];

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([
      failed('unknown-state'),
      failed('unknown-state'),
    ]);
    expect(host.exchanges).toHaveLength(1);
    expect(host.store.writes).toBe(1);
  });

  it.each([
    ['no code and no state', () => REDIRECT, 1],
    ['an error', (state: string) => `${REDIRECT}&error=access_denied&state=${state}`, 0],
    [
      'an error beside a code',
      (state: string) => `${REDIRECT}&error=access_denied&code=${CODE}&state=${state}`,
      0,
    ],
  ])('saves nothing when denied with %s', async (_name, callbackOf, left) => {
    const host = harness();
    const started = await host.begin();

    expect(await host.complete(callbackOf(started.state))).toEqual(failed('denied'));
    expect(host.exchanges).toEqual([]);
    expect(host.store.writes).toBe(0);
    expect(host.pending.size).toBe(left);
  });

  it('saves nothing once the attempt has expired', async () => {
    const host = harness();
    const started = await host.begin();
    host.advance(10 * 60 * 1000);

    expect(await host.complete(started.callback)).toEqual(failed('unknown-state'));
    expect(host.exchanges).toEqual([]);
    expect(host.store.writes).toBe(0);
  });

  it('checks the expiry itself when the pending store does not', async () => {
    let time = 0;
    let kept: unknown;
    let calls = 0;
    const signIn = createOpenRouterSignIn({
      pending: {
        savePending: async (_state, value) => void (kept = value),
        takePending: async () => kept,
      },
      credentials: createOutboundCredentials({
        store: { read: async () => undefined, write: async () => ({ ok: true, revision: '1' }) },
        resolveGrant: async (scope) => scope,
      }),
      now: () => time,
      fetch: async () => {
        calls += 1;
        return Response.json({ key: KEY });
      },
    });
    await signIn.begin({ ...OWNER, redirectUri: REDIRECT });
    time = 10 * 60 * 1000;

    expect(await signIn.complete({ ...OWNER, callbackUrl: `${REDIRECT}&code=c&state=s` })).toEqual(
      failed('expired'),
    );
    expect(calls).toBe(0);
  });

  it.each([
    ['owner', { ownerId: 'user-2', workspaceId: 'workspace-1' }],
    ['workspace', { ownerId: 'user-1', workspaceId: 'workspace-2' }],
  ])('saves nothing for the wrong %s, and leaves the attempt', async (_name, other) => {
    const host = harness();
    const started = await host.begin();

    expect(await host.complete(started.callback, other)).toEqual(failed('unknown-state'));
    expect(host.exchanges).toEqual([]);
    expect(host.store.writes).toBe(0);
    const own = await host.complete(started.callback);
    expect(own.ok).toBe(true);
  });

  it.each([
    'https://evil.example/openrouter/callback?tab=models',
    'https://app.example/other?tab=models',
    'http://app.example/openrouter/callback?tab=models',
    'https://app.example/openrouter/callback?tab=other',
  ])('saves nothing for the redirect %s', async (redirect) => {
    const host = harness();
    const started = await host.begin();

    expect(await host.complete(`${redirect}&code=${CODE}&state=${started.state}`)).toEqual(
      failed('wrong-redirect'),
    );
    expect(host.exchanges).toEqual([]);
    expect(host.store.writes).toBe(0);
    expect(host.pending.size).toBe(0);
  });

  it.each([
    ['403', () => new Response(`${CODE} ${KEY}`, { status: 403 }), 'exchange-refused'],
    [
      'a redirect',
      () => new Response(null, { status: 307, headers: { location: 'https://evil.example' } }),
      'exchange-refused',
    ],
    ['no connection', () => Promise.reject(new Error(CODE)), 'exchange-unavailable'],
    ['truncated JSON', () => new Response('{"key":"sk-or'), 'malformed-response'],
    ['no key', () => Response.json({ user_id: 'u' }), 'malformed-response'],
    ['an empty key', () => Response.json({ key: '' }), 'malformed-response'],
    ['a key with spaces', () => Response.json({ key: 'sk or' }), 'malformed-response'],
    ['a numeric user', () => Response.json({ key: KEY, user_id: 1 }), 'malformed-response'],
    [
      'a key beside an error',
      () => Response.json({ key: KEY, error: { message: 'no' } }),
      'malformed-response',
    ],
    ['an array', () => Response.json([KEY]), 'malformed-response'],
  ] as const)('saves nothing when the exchange answers %s', async (_name, answer, code) => {
    const host = harness();
    host.answer(answer);
    const started = await host.begin();
    const result = await host.complete(started.callback);

    expect(result).toEqual(failed(code));
    expect(host.exchanges).toHaveLength(1);
    expect(host.store.writes).toBe(0);
    expect(await host.usable(started.connectionId)).toBe('not-found');
    expect(host.pending.size).toBe(0);
  });

  it('does not exchange for a connection disconnected before the callback', async () => {
    const host = harness();
    const started = await host.begin();
    await host.signIn.disconnect({ ...OWNER, connectionId: started.connectionId });

    expect(await host.complete(started.callback)).toEqual(failed('disconnected'));
    expect(host.exchanges).toEqual([]);
    expect(host.store.writes).toBe(0);
  });

  it('cannot recreate a connection disconnected during the exchange', async () => {
    const host = harness();
    const started = await host.begin();
    host.answer(async () => {
      await host.signIn.disconnect({ ...OWNER, connectionId: started.connectionId });
      return Response.json({ key: KEY });
    });

    expect(await host.complete(started.callback)).toEqual(failed('disconnected'));
    expect(host.store.writes).toBe(0);
    expect(await host.usable(started.connectionId)).toBe('revoked');
  });

  it('leaves the connection unusable when the write fails', async () => {
    const host = harness();
    const started = await host.begin();
    host.store.failWrites = true;
    const result = await host.complete(started.callback);

    expect(result).toEqual(failed('save-failed'));
    expect(await host.usable(started.connectionId)).toBe('revoked');
  });

  it('reports a failed pending write without starting', async () => {
    const host = harness();
    host.store.failPending = true;

    expect(await host.signIn.begin({ ...OWNER, redirectUri: REDIRECT })).toEqual(
      failed('save-failed'),
    );
  });
});

describe('a supplied key', () => {
  it('stores one metered key under a new connection, with no exchange', async () => {
    const host = harness();
    const result = await host.signIn.connectWithKey({ ...OWNER, key: KEY });

    expect(result).toMatchObject({ ok: true, auth: 'api-key', billing: 'api-key' });
    expect(JSON.stringify(result)).not.toContain(KEY);
    expect(host.exchanges).toEqual([]);
    expect(host.store.writes).toBe(1);
    expect(result.ok && (await host.usable(result.connectionId))).toBe(KEY);
  });

  it('leaves nothing usable when the write fails', async () => {
    const host = harness();
    host.store.failWrites = true;

    expect(await host.signIn.connectWithKey({ ...OWNER, key: KEY })).toEqual(failed('save-failed'));
    for (const record of host.records.values()) {
      expect(record.value).toMatchObject({ state: 'revoked' });
    }
  });

  it.each(['', ' ', 'sk or', 'sk-or\n', 'clé'])('refuses %j', async (key) => {
    const host = harness();

    expect(await host.signIn.connectWithKey({ ...OWNER, key })).toEqual(failed('invalid-request'));
    expect(host.store.writes).toBe(0);
  });
});

describe('one request billed to the stored key', () => {
  /** The stored credential, fed to the connection a host would register. */
  async function invoke(key: string) {
    const host = createExampleConnectionHost({}, key);
    const sent: { url: string; authorization: string | null }[] = [];
    const connection = createOpenRouterConnection({
      admission: host.admission,
      connection: host.connection(),
      request: host.request(),
      fetch: async (url, init) => {
        sent.push({ url, authorization: new Headers(init?.headers).get('authorization') });
        return Response.json(openRouterPlainResponse);
      },
    });
    const conversation = new Conversation();
    conversation.appendUserMessage('hello');
    await connection.generate({ model: 'meta-llama/llama-3.3-70b-instruct' })({
      conversation,
      step: 0,
      toolbox: createToolbox([]),
    });
    return { sent, billing: host.connection().billing };
  }
  const expected = {
    billing: 'api-key' as const,
    sent: [
      { url: 'https://openrouter.ai/api/v1/chat/completions', authorization: `Bearer ${KEY}` },
    ],
  };

  it('after a callback', async () => {
    const host = harness();
    const started = await host.begin();
    await host.complete(started.callback);

    expect(await invoke(await host.usable(started.connectionId))).toEqual(expected);
  });

  it('after a supplied key', async () => {
    const host = harness();
    const result = await host.signIn.connectWithKey({ ...OWNER, key: KEY });

    expect(await invoke(await host.usable(result.ok ? result.connectionId : ''))).toEqual(expected);
  });
});

describe('a save and its revoke both failing', () => {
  it.each(['pasted', 'pkce'] as const)(
    'names the connection of a %s key the store kept, so the host can disconnect it',
    async (flow) => {
      const host = harness();
      const started = flow === 'pkce' ? await host.begin() : undefined;
      // The key lands, its answer is lost, and the store stays down for the revoke.
      host.store.downAfterWrite = true;
      const result =
        started === undefined
          ? await host.signIn.connectWithKey({ ...OWNER, key: KEY })
          : await host.complete(started.callback);
      host.store.downAfterWrite = false;
      host.store.down = false;

      expect(result).toEqual({
        ok: false,
        code: 'cleanup-failed',
        connectionId: expect.any(String),
      });
      const { connectionId } = result as { connectionId: string };
      if (started !== undefined) expect(connectionId).toBe(started.connectionId);
      expect(await host.usable(connectionId)).toBe(KEY);
      expect(await host.signIn.disconnect({ ...OWNER, connectionId })).toEqual({ ok: true });
      expect(await host.usable(connectionId)).toBe('revoked');
    },
  );

  it.each([
    ['rejects', () => Promise.reject(new Error(KEY))],
    ['answers a failure', async () => ({ ok: false as const, code: 'store-unavailable' as const })],
  ])('reports cleanup-failed when the revoke %s', async (_name, revoke) => {
    const signIn = createOpenRouterSignIn({
      pending: { savePending: async () => {}, takePending: async () => undefined },
      credentials: {
        save: () => Promise.reject(new Error(KEY)),
        revoke,
        status: async () => ({ ok: false, code: 'not-found' }),
      },
      fetch: async () => Response.json({ key: KEY }),
    });
    const result = await signIn.connectWithKey({ ...OWNER, key: KEY });

    expect(result).toEqual({ ok: false, code: 'cleanup-failed', connectionId: expect.any(String) });
    expect(JSON.stringify(result)).not.toContain(KEY);
  });
});

describe('malformed input', () => {
  it.each([
    'not a url',
    'ftp://app.example/callback',
    'https://user@app.example/callback',
    'https://app.example/callback#fragment',
  ])('refuses the redirect %s', async (redirectUri) => {
    const host = harness();

    expect(await host.signIn.begin({ ...OWNER, redirectUri })).toEqual(failed('invalid-request'));
    expect(host.pending.size).toBe(0);
  });

  it('refuses a callback that is not a URL, and one with a code and no state', async () => {
    const host = harness();

    expect(await host.complete('nonsense')).toEqual(failed('invalid-request'));
    expect(await host.complete(`${REDIRECT}&code=${CODE}`)).toEqual(failed('unknown-state'));
    expect(host.exchanges).toEqual([]);
  });
});
