import { principalFromJwtClaims, type Principal } from '@lostgradient/backchannel';
import { createApiKeys } from '@lostgradient/credentials/api-keys';
import { MemoryStorage, type Storage } from '@lostgradient/storage';
import { describe, expect, it } from 'bun:test';
import { createApiKeyManagementHandler } from './backchannel.ts';

const policy = {
  authorizeManagement: async () => true,
  resolveAuthority: async (identity: { workspaceId: string; subject: string }) => ({
    ...identity,
    scopes: ['read'],
  }),
};

/** The same store with `onRead` run before every kind of read it offers. */
function watched(storage: MemoryStorage, onRead: (key: string) => void | Promise<void>): Storage {
  return {
    capabilities: () => storage.capabilities(),
    get: async (key) => {
      await onRead(key);
      return storage.get(key);
    },
    async *scan(...args) {
      await onRead(args[0]);
      yield* storage.scan(...args);
    },
    put: (...args) => storage.put(...args),
    delete: (...args) => storage.delete(...args),
    batch: (...args) => storage.batch(...args),
    conditionalBatch: (...args) => storage.conditionalBatch(...args),
    [Symbol.dispose]: () => {},
  };
}

/** The settings route of workspace A over `storage`, for these service accounts. */
function settings(storage: Storage, subjects: string[]) {
  const keys = createApiKeys<Principal>({ storage, ...policy });
  const handler = createApiKeyManagementHandler({
    host: {
      keys,
      currentManager: async () => true,
      targets: async () => subjects.map((subject) => ({ subject, scopes: ['read'] })),
      allowedActions: async () => ['rotate', 'revoke'],
      overlapCutoff: () => Date.now() + 60_000,
    },
    authenticateSession: async () => ({
      method: 'jwt',
      principal: {
        ...principalFromJwtClaims({ sub: 'manager' }),
        workspace: {
          version: 1,
          workspaceId: 'A',
          actorId: 'manager',
          actorKind: 'user',
          owner: 'owner',
          membershipRevision: '1',
          capabilities: ['workspace:use', 'workspace:manage'],
        },
      },
    }),
    publicOrigin: 'https://app.test',
    guardWrite: async () => true,
  });
  return async (method: 'revoke' | 'rotate', id: string) => {
    const response = await handler(
      new Request('https://app.test/key-admin/jsonrpc', {
        method: 'POST',
        headers: { origin: 'https://app.test', 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: `api.keys.${method}`,
          params: { id },
        }),
      }),
    );
    return (await response.json()) as {
      result?: { id: string; secret?: string };
      error?: unknown;
    };
  };
}

/** Issue `count` keys over `subjects` in turn and return them. */
async function issueKeys(storage: Storage, count: number, subjects: string[]) {
  const keys = createApiKeys({ storage, ...policy });
  const issued = [];
  for (let index = 0; index < count; index++)
    issued.push(
      await keys.issue('manager', {
        workspaceId: 'A',
        subject: subjects[index % subjects.length],
        label: `key ${index}`,
        scopes: ['read'],
      }),
    );
  return issued;
}

it('refuses at setup a key service that cannot look up one key', () => {
  using storage = new MemoryStorage();
  const keys = { ...createApiKeys<Principal>({ storage, ...policy }) };
  Reflect.deleteProperty(keys, 'find');
  expect(() =>
    createApiKeyManagementHandler({
      host: {
        keys,
        currentManager: async () => true,
        targets: async () => [],
        allowedActions: async () => [],
        overlapCutoff: () => 0,
      },
      authenticateSession: async () => ({
        method: 'jwt',
        principal: principalFromJwtClaims({ sub: 'manager' }),
      }),
      publicOrigin: 'https://app.test',
      guardWrite: async () => true,
    }),
  ).toThrow('Install @lostgradient/credentials 0.8.0 or later.');
});

describe('the reads of one revoke or rotate', () => {
  it.each([
    ['revoke', ['service']],
    ['rotate', ['service']],
    ['revoke', ['first', 'second', 'third', 'fourth']],
    ['rotate', ['first', 'second', 'third', 'fourth']],
  ] as const)('%s reads as much with 500 keys as with one, for %j', async (method, targets) => {
    const subjects = [...targets];
    const counted: number[] = [];
    for (const count of [1, 25, 500]) {
      using storage = new MemoryStorage();
      const issued = await issueKeys(storage, count, subjects);
      let reads = 0;
      const call = settings(
        watched(storage, () => void reads++),
        subjects,
      );
      const answer = await call(method, issued.at(-1)!.id);
      expect(answer.error).toBeUndefined();
      counted.push(reads);
    }
    // One record per target, the last use of the key found, and the record the write conditions on.
    expect(counted).toEqual(Array.from({ length: 3 }, () => subjects.length + 2));
  });

  it('revokes one of 500 keys on a store that refuses after 50 reads', async () => {
    using storage = new MemoryStorage();
    const issued = await issueKeys(storage, 500, ['service']);
    const chosen = issued[250];
    const keys = createApiKeys({ storage, ...policy, now: () => 1_000 });
    expect(await keys.verify(chosen.secret)).not.toBeNull();
    let reads = 0;
    const call = settings(
      watched(storage, () => {
        if (++reads > 50) throw new Error('Too many queries');
      }),
      ['service'],
    );

    expect(await call('revoke', chosen.id)).toMatchObject({ result: { revoked: true } });

    const revoked = await keys.find('manager', {
      workspaceId: 'A',
      subject: 'service',
      id: chosen.id,
    });
    expect(revoked?.revokedAt).toBeNumber();
    expect(await keys.verify(chosen.secret)).toBeNull();
  });
});

it('gives a key of no target, a key of another workspace and an unknown ID one answer', async () => {
  using storage = new MemoryStorage();
  const keys = createApiKeys({ storage, ...policy });
  const input = { workspaceId: 'A', subject: 'service', label: 'sync', scopes: ['read'] };
  await keys.issue('manager', input);
  const untargeted = await keys.issue('manager', { ...input, subject: 'hidden' });
  const elsewhere = await keys.issue('manager', { ...input, workspaceId: 'B' });
  const snapshot = async () => {
    const entries = await Array.fromAsync(storage.scan(''));
    return entries.map(([key, value]) => [key, [...value]]);
  };
  const before = await snapshot();
  const call = settings(storage, ['service', 'office']);

  for (const method of ['revoke', 'rotate'] as const) {
    const unknown = await call(method, '0'.repeat(64));
    expect(unknown.error).toBeDefined();
    for (const id of [untargeted.id, elsewhere.id, 'odd: %\u0000'])
      expect(await call(method, id)).toEqual(unknown);
  }
  expect(await snapshot()).toEqual(before);
});

describe('a key that changes between the lookup and the write', () => {
  /** Run `method` on one key with `change` applied just before its second read of the record. */
  async function interrupted(
    method: 'revoke' | 'rotate',
    change: (keys: ReturnType<typeof createApiKeys<string>>, id: string) => Promise<unknown>,
  ) {
    const storage = new MemoryStorage();
    const keys = createApiKeys<string>({ storage, ...policy });
    const [issued] = await issueKeys(storage, 1, ['service']);
    const id = issued.id;
    let recordReads = 0;
    const call = settings(
      watched(storage, async (key) => {
        if (key === `api-keys:record:${id}` && ++recordReads === 2) await change(keys, id);
      }),
      ['service'],
    );
    const answer = await call(method, id);
    expect(recordReads).toBe(2);
    const listed = await keys.list('manager', { workspaceId: 'A', subject: 'service' });
    return { answer, listed, key: listed.find((entry) => entry.id === id)! };
  }
  const target = { workspaceId: 'A', subject: 'service' };
  const revokeIt = (keys: ReturnType<typeof createApiKeys<string>>, id: string) =>
    keys.revoke('other', { ...target, id });
  const rotateIt = (keys: ReturnType<typeof createApiKeys<string>>, id: string) =>
    keys.rotate('other', { ...target, id, retiresAt: Date.now() + 60_000 });

  it('answers a revoke of a key already revoked', async () => {
    const { answer, key } = await interrupted('revoke', revokeIt);
    expect(answer.result).toBeDefined();
    expect(key.revokedAt).toBeNumber();
  });

  it('revokes a key already rotated and leaves its replacement', async () => {
    const { answer, listed, key } = await interrupted('revoke', rotateIt);
    expect(answer.result).toBeDefined();
    expect(key.revokedAt).toBeNumber();
    expect(key.retiresAt).toBeNumber();
    expect(listed.filter((entry) => entry.revokedAt === undefined)).toHaveLength(1);
  });

  it.each([
    ['revoked', revokeIt, 1],
    ['rotated', rotateIt, 2],
  ] as const)(
    'refuses to rotate a key already %s and issues nothing',
    async (_state, change, count) => {
      const { answer, listed } = await interrupted('rotate', change);
      expect(answer.error).toBeDefined();
      expect(listed).toHaveLength(count);
    },
  );
});
