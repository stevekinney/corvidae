import { MemoryStorage } from '@lostgradient/storage';
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { describe, expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { createProtectedHttpHandler } from '../http.ts';
import { OAuthStore } from '../oauth-store.ts';
import { hostedOAuth } from './issuer.ts';

const origin = 'https://issuer.test';
const resource = `${origin}/mcp`;
const redirect = 'https://client.test/callback';
const verifier = 'a'.repeat(43);
const owner = { subject: 'subject', tenant: 'tenant' };

type Listener = (grantId: string) => Promise<void>;

/**
 * A connected client whose first refresh token is already spent: whoever presents it now is
 * replaying it. The server cannot tell the client from a thief, because both send the same request.
 */
async function connected(listener?: Listener) {
  const storage = new MemoryStorage();
  const store = new OAuthStore(storage);
  const told: string[] = [];
  const reported: unknown[] = [];
  const issuer = hostedOAuth({
    issuer: origin,
    resource,
    scopes: ['read'],
    startingScopes: ['read'],
    scopeDescriptions: { read: 'Read' },
    store,
    notifyGrantRevoked: (grantId) => {
      told.push(grantId);
      return listener ? listener(grantId) : Promise.resolve();
    },
    reportError: (error) => reported.push(error),
    identity: {
      session: async () => null,
      signIn: async () => new Response(null, { status: 401 }),
      principalForGrant: async () => ({ delegableScopes: ['read'] }),
    },
  });
  await store.registerClient({
    issuer: origin,
    clientId: 'client',
    name: 'Client',
    redirectUris: [redirect],
    grantTypes: ['authorization_code', 'refresh_token'],
    authentication: 'none',
    secretHash: null,
    secretExpiresAt: null,
  });
  await store.createConsent('transaction', {
    issuer: origin,
    ...owner,
    resource,
    scopes: ['read'],
    state: '',
    client: 'client',
    redirect,
    csrf: 'csrf',
    binding: 'binding',
    challenge: createHash('sha256').update(verifier).digest('base64url'),
    expiresAt: Date.now() + 3_600_000,
  });
  await store.approveConsent(
    'transaction',
    { issuer: origin, client: 'client', csrf: 'csrf', binding: 'binding', subject: owner.subject },
    { grantId: 'grant', code: 'code', ...owner, resource, scopes: ['read'] },
  );
  await store.activateGrant('grant');
  await store.exchange({
    issuer: origin,
    code: 'code',
    client: 'client',
    redirect,
    resource,
    verifier,
    access: 'access',
    refresh: 'refresh',
    accessExpiresAt: Date.now() + 3_600_000,
    refreshExpiresAt: Date.now() + 7_200_000,
  });
  const post = (path: string, fields: Record<string, string>) =>
    issuer.handle(
      new Request(`${origin}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: 'client', ...fields }),
      }),
    );
  const refresh = async (refreshToken = 'refresh') => {
    const response = await post('/oauth/token', {
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      resource,
    });
    return {
      status: response.status,
      body: (await response.json()) as { error?: string; access_token?: string },
    };
  };
  const rotate = async () => {
    const rotated = await refresh();
    expect(rotated.status).toBe(200);
    return rotated.body.access_token!;
  };
  const active = async () => {
    const grant = await store.getGrant('grant');
    return grant?.active;
  };
  return { storage, store, issuer, post, refresh, rotate, active, told, reported };
}

const refused = { status: 400, body: { error: 'invalid_grant' } };

/** Holds the next conditional batch before it reaches storage, until `release` is called. */
function holdNextWrite(storage: MemoryStorage) {
  const write = storage.conditionalBatch.bind(storage);
  const held = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  spyOn(storage, 'conditionalBatch').mockImplementationOnce(async (conditions, operations) => {
    held.resolve();
    await gate.promise;
    return write(conditions, operations);
  });
  return { held: held.promise, release: gate.resolve };
}

describe('a reused refresh token', () => {
  test('tells the host once, after the revocation is saved', async () => {
    const events: string[] = [];
    const connection = await connected(async () => {
      events.push('told');
    });
    await connection.rotate();
    const write = connection.storage.conditionalBatch.bind(connection.storage);
    spyOn(connection.storage, 'conditionalBatch').mockImplementation(async (...batch) => {
      const applied = await write(...batch);
      events.push('saved');
      return applied;
    });
    expect(await connection.refresh()).toEqual(refused);
    expect(connection.told).toEqual(['grant']);
    expect(events).toEqual(['saved', 'told']);
    expect(await connection.active()).toBe(false);
  });

  test.each<[string, Listener, number]>([
    ['succeeds', async () => {}, 0],
    [
      'throws',
      () => {
        throw new Error('listener');
      },
      1,
    ],
    ['rejects', () => Promise.reject(new Error('listener')), 1],
    ['never returns', () => new Promise<void>(() => {}), 0],
  ])('answers invalid_grant when the listener %s', async (_name, listener, failures) => {
    const connection = await connected(listener);
    await connection.rotate();
    expect(await connection.refresh()).toEqual(refused);
    expect(connection.told).toEqual(['grant']);
    await waitUntil(() => connection.reported.length === failures);
    expect(await connection.active()).toBe(false);
  });

  test('does not tell the host again about an inactive grant', async () => {
    const connection = await connected();
    await connection.rotate();
    expect(await connection.refresh()).toEqual(refused);
    expect(await connection.refresh()).toEqual(refused);
    expect(connection.told).toEqual(['grant']);
  });

  test('says nothing when the owner revoked the grant first', async () => {
    const connection = await connected();
    await connection.rotate();
    await connection.issuer.revokeConnectedApp(owner, 'grant');
    expect(await connection.refresh()).toEqual(refused);
    expect(connection.told).toEqual(['grant']);
  });

  test('tells the host once when two replays arrive at once', async () => {
    const connection = await connected();
    await connection.rotate();
    expect(await Promise.all([connection.refresh(), connection.refresh()])).toEqual([
      refused,
      refused,
    ]);
    expect(connection.told).toEqual(['grant']);
    expect(await connection.active()).toBe(false);
  });

  test('tells the host once when two requests spend one unspent token at once', async () => {
    const connection = await connected();
    const answers = await Promise.all([connection.refresh(), connection.refresh()]);
    expect(answers.map((answer) => answer.status).toSorted((left, right) => left - right)).toEqual([
      200, 400,
    ]);
    expect(connection.told).toEqual(['grant']);
    expect(await connection.active()).toBe(false);
  });

  test('leaves the telling to an owner revocation that saves first', async () => {
    const connection = await connected();
    await connection.rotate();
    const write = holdNextWrite(connection.storage);
    const replay = connection.refresh();
    await write.held;
    expect(await connection.issuer.revokeConnectedApp(owner, 'grant')).toBe(true);
    write.release();
    expect(await replay).toEqual(refused);
    expect(connection.told).toEqual(['grant']);
  });

  test('tells the host twice when an owner revocation is in flight and the replay saves first', async () => {
    const connection = await connected();
    await connection.rotate();
    const write = holdNextWrite(connection.storage);
    const revocation = connection.issuer.revokeConnectedApp(owner, 'grant');
    await write.held;
    expect(await connection.refresh()).toEqual(refused);
    write.release();
    expect(await revocation).toBe(true);
    // The owner's revocation always tells the host, so that a retry can deliver a lost notice.
    expect(connection.told).toEqual(['grant', 'grant']);
    expect(await connection.active()).toBe(false);
  });

  test('tells the host once for each when the client revokes the token too', async () => {
    const connection = await connected();
    await connection.rotate();
    expect(await connection.refresh()).toEqual(refused);
    const revocation = await connection.post('/oauth/revoke', { token: 'refresh' });
    expect(revocation.status).toBe(200);
    expect(connection.told).toEqual(['grant', 'grant']);
  });
});

describe('a replay whose revoking write reports failure', () => {
  async function failingWrite(landed: boolean, onFailure = () => {}) {
    const connection = await connected();
    await connection.rotate();
    const write = connection.storage.conditionalBatch.bind(connection.storage);
    spyOn(connection.storage, 'conditionalBatch').mockImplementationOnce(async (...batch) => {
      if (landed) await write(...batch);
      onFailure();
      throw new Error('lost reply');
    });
    return connection;
  }

  test('tells the host when reading back shows the grant revoked', async () => {
    const connection = await failingWrite(true);
    expect(await connection.refresh()).toEqual(refused);
    expect(connection.told).toEqual(['grant']);
    expect(await connection.active()).toBe(false);
  });

  test('says nothing when the write did not land, and tells on the next replay', async () => {
    const connection = await failingWrite(false);
    expect(await connection.refresh()).toEqual({ status: 500, body: { error: 'server_error' } });
    expect(connection.told).toEqual([]);
    expect(await connection.active()).toBe(true);
    expect(await connection.refresh()).toEqual(refused);
    expect(connection.told).toEqual(['grant']);
  });

  test.each([true, false])(
    'tells the host anyway when reading back fails and the write landed: %p',
    async (landed) => {
      // Grant reads fail from the moment the write does.
      let unreadable = false;
      const connection = await failingWrite(landed, () => {
        unreadable = true;
      });
      const read = connection.storage.get.bind(connection.storage);
      const reads = spyOn(connection.storage, 'get').mockImplementation(async (name) => {
        if (unreadable && name.startsWith('oauth:grant:')) throw new Error('unreadable');
        return read(name);
      });
      expect(await connection.refresh()).toEqual({ status: 500, body: { error: 'server_error' } });
      expect(connection.told).toEqual(['grant']);
      reads.mockRestore();
      expect(await connection.active()).toBe(!landed);
    },
  );
});

test('a replay closes a live connection that is waiting for its next message', async () => {
  const listeners = new Map<string, () => void>();
  const connection = await connected(async (grantId) => {
    listeners.get(grantId)?.();
  });
  const access = await connection.rotate();
  let cancelled = false;
  const handler = createProtectedHttpHandler({
    origin,
    resourcePath: '/mcp',
    issuer: origin,
    scopes: ['read'],
    verifyAccessToken: connection.issuer.verifyAccessToken,
    resolvePrincipal: async () => ({ delegableScopes: ['read'] }),
    subscribeGrantRevocation(grantId, callback) {
      listeners.set(grantId, callback);
      return () => listeners.delete(grantId);
    },
    dispatch: () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('first'));
          },
          cancel() {
            cancelled = true;
          },
        }),
      ),
  });
  const response = await handler(
    new Request(resource, { headers: { authorization: `Bearer ${access}` } }),
  );
  const reader = response.body!.getReader();
  const first = await reader.read();
  expect(new TextDecoder().decode(first.value)).toBe('first');
  const answered: boolean[] = [];
  const next = reader.read().then((result) => answered.push(result.done));
  await quietFor(20);
  expect(answered).toEqual([]);

  expect(await connection.refresh()).toEqual(refused);
  await quietFor(20);
  expect({ answered, cancelled }).toEqual({ answered: [true], cancelled: true });
  await next;
});
