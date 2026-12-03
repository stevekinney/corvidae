import { MemoryStorage, type Storage } from '@lostgradient/storage';
import { expect, it } from 'bun:test';
import { createApiKeys } from './api-keys.ts';

const target = { workspaceId: 'A', subject: 'warehouse' };
const input = { ...target, label: 'sync', scopes: ['read'] };
const policy = {
  authorizeManagement: async () => true,
  resolveAuthority: async (identity: typeof target) => ({ ...identity, scopes: ['read'] }),
};

/** The same storage with one host's reads or conditional writes replaced. */
function intercept(
  storage: MemoryStorage,
  hooks: Partial<Pick<Required<Storage>, 'get' | 'conditionalBatch'>>,
): Storage {
  return {
    capabilities: () => storage.capabilities(),
    get: hooks.get ?? ((key) => storage.get(key)),
    put: (...args) => storage.put(...args),
    delete: (...args) => storage.delete(...args),
    scan: (...args) => storage.scan(...args),
    batch: (...args) => storage.batch(...args),
    conditionalBatch: hooks.conditionalBatch ?? ((...args) => storage.conditionalBatch(...args)),
    [Symbol.dispose]: () => {},
  };
}

it('reads a key without a last use as never used and records one outside the key record', async () => {
  using storage = new MemoryStorage();
  const keys = createApiKeys({ storage, ...policy, now: () => 1_000 });
  const issued = await keys.issue('manager', input);
  const [unused] = await keys.list('manager', target);
  expect(unused).not.toHaveProperty('lastUsedAt');
  const record = await storage.get(`api-keys:record:${issued.id}`);

  expect(await keys.verify(issued.secret)).toEqual({ ...target, id: issued.id, scopes: ['read'] });

  expect(await keys.list('manager', target)).toMatchObject([{ lastUsedAt: 1_000 }]);
  expect(await storage.get(`api-keys:record:${issued.id}`)).toEqual(record);
});

it('writes a last use at most once a minute', async () => {
  using storage = new MemoryStorage();
  let clock = 1_000;
  const keys = createApiKeys({ storage, ...policy, now: () => clock });
  const issued = await keys.issue('manager', input);
  const usedAt = async (time: number) => {
    clock = time;
    await keys.verify(issued.secret);
    const [listed] = await keys.list('manager', target);
    return listed?.lastUsedAt;
  };

  expect(await usedAt(1_000)).toBe(1_000);
  expect(await usedAt(60_999)).toBe(1_000);
  expect(await usedAt(61_000)).toBe(61_000);
});

it('lets only one of two concurrent verifies write', async () => {
  using storage = new MemoryStorage();
  const winner = createApiKeys({ storage, ...policy, now: () => 2_000 });
  const issued = await winner.issue('manager', input);
  const written: boolean[] = [];
  const loser = createApiKeys({
    storage: intercept(storage, {
      // The other verify commits after this one has read the previous value.
      conditionalBatch: async (...args) => {
        await winner.verify(issued.secret);
        const applied = await storage.conditionalBatch(...args);
        written.push(applied);
        return applied;
      },
    }),
    ...policy,
    now: () => 1_000,
  });

  expect(await loser.verify(issued.secret)).toMatchObject(target);

  expect(written).toEqual([false]);
  expect(await winner.list('manager', target)).toMatchObject([{ lastUsedAt: 2_000 }]);
});

it('revokes a key that is verified between the revoke reading and writing it', async () => {
  using storage = new MemoryStorage();
  const keys = createApiKeys({ storage, ...policy, now: () => 1_000 });
  const issued = await keys.issue('manager', input);
  const revoker = createApiKeys({
    storage: intercept(storage, {
      conditionalBatch: async (...args) => {
        expect(await keys.verify(issued.secret)).not.toBeNull();
        return storage.conditionalBatch(...args);
      },
    }),
    ...policy,
    now: () => 1_000,
  });

  await revoker.revoke('manager', { ...target, id: issued.id });

  expect(await keys.list('manager', target)).toMatchObject([
    { revokedAt: 1_000, lastUsedAt: 1_000 },
  ]);
  expect(await keys.verify(issued.secret)).toBeNull();
});

it('keeps a key revoked, with no use recorded, when the revoke lands during a verify', async () => {
  using storage = new MemoryStorage();
  let interrupt: (() => Promise<void>) | undefined;
  const keys = createApiKeys({
    storage,
    authorizeManagement: policy.authorizeManagement,
    resolveAuthority: async (identity) => {
      await interrupt?.();
      return policy.resolveAuthority(identity);
    },
    now: () => 1_000,
  });
  const issued = await keys.issue('manager', input);
  interrupt = () => keys.revoke('manager', { ...target, id: issued.id });

  await keys.verify(issued.secret);
  interrupt = undefined;

  const [listed] = await keys.list('manager', target);
  expect(listed?.revokedAt).toBe(1_000);
  expect(listed).not.toHaveProperty('lastUsedAt');
  expect(await keys.verify(issued.secret)).toBeNull();
});

it('records nothing for a refused credential', async () => {
  using storage = new MemoryStorage();
  let clock = 10;
  let member = true;
  const keys = createApiKeys({
    storage,
    authorizeManagement: policy.authorizeManagement,
    resolveAuthority: async (identity) => (member ? policy.resolveAuthority(identity) : null),
    now: () => clock,
  });
  const issued = await keys.issue('manager', { ...input, expiresAt: 100 });

  expect(await keys.verify(`lgk_${issued.id}_${'0'.repeat(64)}`)).toBeNull();
  member = false;
  expect(await keys.verify(issued.secret)).toBeNull();
  member = true;
  clock = 100;
  expect(await keys.verify(issued.secret)).toBeNull();

  expect(await Array.fromAsync(storage.scan('api-keys:last-use:'))).toEqual([]);
});

it('returns the same results when the last use cannot be read or written', async () => {
  using storage = new MemoryStorage();
  const keys = createApiKeys({ storage, ...policy });
  const issued = await keys.issue('manager', input);
  const expected = { ...target, id: issued.id, scopes: ['read'] };
  let refusedWrites = 0;
  const unwritable = createApiKeys({
    storage: intercept(storage, {
      conditionalBatch: async () => {
        refusedWrites++;
        throw new Error('Storage unavailable');
      },
    }),
    ...policy,
  });
  const unreadable = createApiKeys({
    storage: intercept(storage, {
      get: async (key) => {
        if (key.startsWith('api-keys:last-use:')) throw new Error('Storage unavailable');
        return storage.get(key);
      },
    }),
    ...policy,
  });

  expect(await unwritable.verify(issued.secret)).toEqual(expected);
  expect(refusedWrites).toBe(1);
  expect(await unreadable.verify(issued.secret)).toEqual(expected);
  expect(await unreadable.list('manager', target)).toMatchObject([{ id: issued.id }]);
});

it('reads a malformed last use as never used and replaces it on the next verify', async () => {
  using storage = new MemoryStorage();
  const keys = createApiKeys({ storage, ...policy, now: () => 1_000 });
  const issued = await keys.issue('manager', input);
  await storage.put(`api-keys:last-use:${issued.id}`, new TextEncoder().encode('null'));
  const [malformed] = await keys.list('manager', target);
  expect(malformed).not.toHaveProperty('lastUsedAt');

  await keys.verify(issued.secret);

  expect(await keys.list('manager', target)).toMatchObject([{ lastUsedAt: 1_000 }]);
});

it('waits a minute before retrying a last-use write that failed', async () => {
  using storage = new MemoryStorage();
  let clock = 1_000;
  let failing = true;
  let attempts = 0;
  const { secret } = await createApiKeys({ storage, ...policy }).issue('manager', input);
  const keys = createApiKeys({
    storage: intercept(storage, {
      conditionalBatch: async (...args) => {
        attempts++;
        if (failing) throw new Error('database is locked');
        return storage.conditionalBatch(...args);
      },
    }),
    ...policy,
    now: () => clock,
  });
  const attemptsAt = async (time: number) => {
    clock = time;
    expect(await keys.verify(secret)).toMatchObject(target);
    return attempts;
  };

  expect(await attemptsAt(1_000)).toBe(1);
  expect(await attemptsAt(60_999)).toBe(1);
  expect(await attemptsAt(61_000)).toBe(2);
  failing = false;
  expect(await attemptsAt(121_000)).toBe(3);

  expect(await keys.list('manager', target)).toMatchObject([{ lastUsedAt: 121_000 }]);
});

it('does not start a second last-use write while one has not settled', async () => {
  using storage = new MemoryStorage();
  const { secret } = await createApiKeys({ storage, ...policy }).issue('manager', input);
  const started = Promise.withResolvers<void>();
  const stalled = Promise.withResolvers<boolean>();
  let attempts = 0;
  const keys = createApiKeys({
    storage: intercept(storage, {
      conditionalBatch: async () => {
        // Only the first write stalls, so a second one fails the count instead of hanging.
        if (++attempts > 1) return false;
        started.resolve();
        return stalled.promise;
      },
    }),
    ...policy,
    now: () => 1_000,
  });

  const first = keys.verify(secret);
  await started.promise;
  expect(await keys.verify(secret)).toMatchObject(target);

  expect(attempts).toBe(1);
  stalled.resolve(true);
  expect(await first).toMatchObject(target);
});

it('keeps holding back for a newer pending write when an older one settles', async () => {
  using storage = new MemoryStorage();
  const { secret } = await createApiKeys({ storage, ...policy }).issue('manager', input);
  const stall = () => ({
    started: Promise.withResolvers<void>(),
    settled: Promise.withResolvers<boolean>(),
  });
  const first = stall();
  const second = stall();
  const pending = [first, second];
  let attempts = 0;
  let clock = 1_000;
  const keys = createApiKeys({
    storage: intercept(storage, {
      conditionalBatch: async () => {
        attempts++;
        // Only two writes stall, so a third one fails the count instead of hanging.
        const write = pending.shift();
        if (!write) return false;
        write.started.resolve();
        return write.settled.promise;
      },
    }),
    ...policy,
    now: () => clock,
  });
  const older = keys.verify(secret);
  await first.started.promise;
  clock = 61_000;
  const newer = keys.verify(secret);
  await second.started.promise;
  first.settled.resolve(true);
  await older;

  await keys.verify(secret);

  expect(attempts).toBe(2);
  second.settled.resolve(true);
  await newer;
});

it('records on the next verify after a write that lost its condition', async () => {
  using storage = new MemoryStorage();
  const { secret } = await createApiKeys({ storage, ...policy }).issue('manager', input);
  let lose = true;
  const keys = createApiKeys({
    storage: intercept(storage, {
      conditionalBatch: async (...args) => (lose ? false : storage.conditionalBatch(...args)),
    }),
    ...policy,
    now: () => 1_000,
  });
  await keys.verify(secret);
  lose = false;

  await keys.verify(secret);

  expect(await keys.list('manager', target)).toMatchObject([{ lastUsedAt: 1_000 }]);
});

it('starts a rotated replacement as never used', async () => {
  using storage = new MemoryStorage();
  const keys = createApiKeys({ storage, ...policy, now: () => 10 });
  const issued = await keys.issue('manager', input);
  await keys.verify(issued.secret);

  const replacement = await keys.rotate('manager', { ...target, id: issued.id, retiresAt: 20 });

  const listed = await keys.list('manager', target);
  expect(listed.find((key) => key.id === issued.id)?.lastUsedAt).toBe(10);
  expect(listed.find((key) => key.id === replacement.id)).not.toHaveProperty('lastUsedAt');
});
