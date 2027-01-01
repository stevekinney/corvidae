import { MemoryStorage, type Storage } from '@lostgradient/storage';
import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, it } from 'bun:test';
import { createApiKeys, type ApiKeyManagementRequest } from './api-keys.ts';

const target = { workspaceId: 'A', subject: 'warehouse' };
const input = { ...target, label: 'sync', scopes: ['read'] };
const policy = {
  authorizeManagement: async () => true,
  resolveAuthority: async (identity: typeof target) => ({ ...identity, scopes: ['read'] }),
};

/** The same store with each read noted, and optionally changed, before it runs. */
function watched(
  storage: Storage,
  onRead: (method: string, keys: string[]) => void | Promise<void>,
) {
  const view: Storage = {
    capabilities: () => storage.capabilities(),
    get: async (key) => {
      await onRead('get', [key]);
      return storage.get(key);
    },
    put: (...args) => storage.put(...args),
    delete: (...args) => storage.delete(...args),
    async *scan(...args) {
      await onRead('scan', [args[0]]);
      yield* storage.scan(...args);
    },
    batch: (...args) => storage.batch(...args),
    conditionalBatch: (...args) => storage.conditionalBatch!(...args),
    [Symbol.dispose]: () => {},
  };
  if (storage.getMany)
    view.getMany = async (keys) => {
      await onRead('getMany', [...keys]);
      return storage.getMany!(keys);
    };
  return view;
}

const snapshot = async (storage: Storage) => {
  const entries = await Array.fromAsync(storage.scan(''));
  return entries.map(([key, value]) => [key, [...value]]);
};

describe('find', () => {
  it('answers what the list shows for a live, used, revoked, retired and expired key', async () => {
    using storage = new MemoryStorage();
    let clock = 10;
    const keys = createApiKeys({ storage, ...policy, now: () => clock });
    const live = await keys.issue('manager', input);
    const used = await keys.issue('manager', input);
    await keys.verify(used.secret);
    const revoked = await keys.issue('manager', input);
    await keys.revoke('manager', { ...target, id: revoked.id });
    const retired = await keys.issue('manager', input);
    await keys.rotate('manager', { ...target, id: retired.id, retiresAt: 20 });
    const expired = await keys.issue('manager', { ...input, expiresAt: 20 });
    clock = 30;

    const listed = await keys.list('manager', target);
    for (const { id } of [live, used, revoked, retired, expired]) {
      const found = await keys.find('manager', { ...target, id });
      expect(found).toEqual(listed.find((key) => key.id === id)!);
      expect(found).not.toHaveProperty('verifier');
    }
    expect(await keys.find('manager', { ...target, id: used.id })).toMatchObject({
      lastUsedAt: 10,
    });
  });

  it('asks the host for the list action before it reads anything', async () => {
    using storage = new MemoryStorage();
    const { id } = await createApiKeys({ storage, ...policy }).issue('manager', input);
    const requests: ApiKeyManagementRequest[] = [];
    const reads: string[] = [];
    const keys = createApiKeys({
      storage: watched(storage, (method) => void reads.push(method)),
      resolveAuthority: policy.resolveAuthority,
      authorizeManagement: async (_actor: string, request) => {
        requests.push(request);
        return false;
      },
    });
    for (const call of [
      () => keys.list('stranger', target),
      () => keys.find('stranger', { ...target, id }),
      () => keys.find('stranger', { ...target, id: '0'.repeat(64) }),
      () => keys.find('stranger', { ...target, id: '' }),
    ])
      expect(await throwingRejectionOf(call())).toThrow('Forbidden');
    expect(requests).toEqual(
      Array.from({ length: 4 }, () => ({ ...target, action: 'list', scopes: [] })),
    );
    expect(reads).toEqual([]);
  });

  it('gives a foreign, an unknown and a malformed ID one answer and leaves the store alone', async () => {
    using storage = new MemoryStorage();
    const owner = createApiKeys({ storage, ...policy });
    const own = await owner.issue('manager', input);
    const sibling = await owner.issue('manager', { ...input, subject: 'office' });
    const elsewhere = await owner.issue('manager', { ...input, workspaceId: 'B' });
    const before = await snapshot(storage);
    const reads: string[] = [];
    const keys = createApiKeys({
      storage: watched(storage, (method) => void reads.push(method)),
      ...policy,
    });
    const readsOf = async (id: string) => {
      reads.length = 0;
      expect(await keys.find('manager', { ...target, id })).toBeNull();
      return [...reads];
    };

    const unknown = await readsOf('0'.repeat(64));
    for (const { id } of [sibling, elsewhere]) expect(await readsOf(id)).toEqual(unknown);

    const malformed = [
      '',
      ' ',
      ':',
      '%',
      '../record',
      '__proto__',
      'nul\u0000byte',
      '\ud800',
      own.id.toUpperCase().replace(/[0-9]/g, 'F'),
      `${own.id} `,
      `${own.id}\n`,
      `:${own.id}`,
      'a'.repeat(10_000),
    ];
    const refused = [sibling.id, elsewhere.id, '0'.repeat(64), ...malformed];
    // A store may refuse such text as a key, so it is never asked for one.
    for (const id of malformed) expect(await readsOf(id)).toEqual([]);
    for (const id of refused) {
      expect(await keys.find('manager', { ...target, id })).toBeNull();
      expect(await throwingRejectionOf(keys.revoke('manager', { ...target, id }))).toThrow(
        new Error('Credential unavailable'),
      );
      expect(
        await throwingRejectionOf(
          keys.rotate('manager', { ...target, id, retiresAt: Date.now() + 60_000 }),
        ),
      ).toThrow(new Error('Credential unavailable'));
    }
    expect(await snapshot(storage)).toEqual(before);
  });

  it('goes by the key record, as revoke does, when a record and its index entry disagree', async () => {
    using storage = new MemoryStorage();
    const keys = createApiKeys({ storage, ...policy });
    const unindexed = await keys.issue('manager', input);
    const unrecorded = await keys.issue('manager', input);
    await storage.delete(`api-keys:index:A:warehouse:${unindexed.id}`);
    await storage.delete(`api-keys:record:${unrecorded.id}`);

    expect(await keys.list('manager', target)).toEqual([]);
    expect(await keys.find('manager', { ...target, id: unrecorded.id })).toBeNull();
    expect(await keys.find('manager', { ...target, id: unindexed.id })).toMatchObject({
      id: unindexed.id,
    });
    await keys.revoke('manager', { ...target, id: unindexed.id });
    expect(await keys.verify(unindexed.secret)).toBeNull();
  });

  it('answers a key whose last use cannot be read', async () => {
    using storage = new MemoryStorage();
    const keys = createApiKeys({
      storage: watched(storage, (_method, [key]) => {
        if (key.startsWith('api-keys:last-use:')) throw new Error('Storage unavailable');
      }),
      ...policy,
    });
    const { id } = await keys.issue('manager', input);
    const found = await keys.find('manager', { ...target, id });
    expect(found).toMatchObject({ id });
    expect(found).not.toHaveProperty('lastUsedAt');
  });
});

describe('list on a store with a bulk read', () => {
  it('keeps the order and the output of single reads', async () => {
    using storage = new BunSQLiteStorage(':memory:');
    let clock = 10;
    const keys = createApiKeys({ storage, ...policy, now: () => clock });
    for (let index = 0; index < 120; index++) {
      const key = await keys.issue('manager', { ...input, label: `key ${index}` });
      clock++;
      if (index % 3 === 0) await keys.verify(key.secret);
      if (index % 5 === 0) await keys.revoke('manager', { ...target, id: key.id });
    }
    // An index entry whose record is gone is skipped.
    const [gone] = await keys.list('manager', target);
    await storage.delete(`api-keys:record:${gone.id}`);

    const single = watched(storage, () => {});
    delete single.getMany;
    const calls: string[] = [];
    const bulk = watched(storage, (method) => void calls.push(method));
    const expected = await createApiKeys({ storage: single, ...policy }).list('manager', target);
    expect(expected).toHaveLength(119);
    expect(await createApiKeys({ storage: bulk, ...policy }).list('manager', target)).toEqual(
      expected,
    );
    expect(calls).toEqual(['scan', 'getMany', 'getMany']);
  });

  it('loses only the last uses it cannot read when the bulk read of them fails', async () => {
    using storage = new BunSQLiteStorage(':memory:');
    const keys = createApiKeys({ storage, ...policy, now: () => 10 });
    const first = await keys.issue('manager', input);
    const second = await keys.issue('manager', input);
    await keys.verify(first.secret);
    await keys.verify(second.secret);
    const unreadable = `api-keys:last-use:${second.id}`;
    const partly = createApiKeys({
      storage: watched(storage, (_method, asked) => {
        if (asked.includes(unreadable)) throw new Error('Storage unavailable');
      }),
      ...policy,
    });

    const listed = await partly.list('manager', target);
    expect(listed).toHaveLength(2);
    expect(listed.find(({ id }) => id === first.id)?.lastUsedAt).toBe(10);
    expect(listed.find(({ id }) => id === second.id)).not.toHaveProperty('lastUsedAt');
  });

  it('shows one committed state of each key changed while the list runs', async () => {
    using storage = new BunSQLiteStorage(':memory:');
    const keys = createApiKeys({ storage, ...policy, now: () => 10 });
    const revoked = await keys.issue('manager', input);
    const rotated = await keys.issue('manager', input);
    const used = await keys.issue('manager', input);
    let reads = 0;
    const reader = createApiKeys({
      storage: watched(storage, async (method) => {
        if (method !== 'getMany') return;
        reads++;
        if (reads === 1) {
          await keys.revoke('manager', { ...target, id: revoked.id });
          await keys.rotate('manager', { ...target, id: rotated.id, retiresAt: 20 });
        } else {
          await keys.verify(used.secret);
        }
      }),
      ...policy,
    });

    const listed = await reader.list('manager', target);
    expect(reads).toBe(2);
    // The replacement is indexed after the list read the index, so the next list shows it.
    expect(listed.map(({ id }) => id)).toEqual([revoked.id, rotated.id, used.id].toSorted());
    expect(listed.find(({ id }) => id === revoked.id)?.revokedAt).toBe(10);
    expect(listed.find(({ id }) => id === rotated.id)?.retiresAt).toBe(20);
    expect(listed.find(({ id }) => id === used.id)?.lastUsedAt).toBe(10);
    expect(await keys.list('manager', target)).toHaveLength(4);
  });
});
