import {
  openPostgresTestDatabase,
  requireOpenedPostgresTestDatabase,
} from '@lostgradient/testing/postgres-server';
import { afterAll, describe, expect, it } from 'bun:test';
import { PostgresStorage } from './postgres.ts';

/** Writers that start together. Each needs its own committed round on a shared row. */
const WRITERS = 8;
const ROUNDS = 5;

// Opened at load, before any hook is timed — see `openPostgresTestDatabase`.
const database = await openPostgresTestDatabase();

/**
 * Writers whose conditions all hold and that all write one key serialize one commit per round:
 * Postgres aborts every waiter with `40001` when the winner commits. With immediate retries and
 * a small attempt cap the last writers in the queue ran out of attempts and threw
 * `conditionalBatch exhausted … attempts` (COR-1907). Backing off lets the queue drain, so every
 * writer commits. The only deadline here is the hang guard.
 */
describe.skipIf(database === null)('PostgresStorage conditionalBatch contention (live pg)', () => {
  const live = () => requireOpenedPostgresTestDatabase(database);
  afterAll(() => live()[Symbol.asyncDispose]());

  it('commits or fails the condition for every writer on one key, and none exhausts', async () => {
    const storages = Array.from(
      { length: WRITERS },
      () => new PostgresStorage({ url: live().url, table: 'weft_contended_kv' }),
    );
    try {
      const [first] = storages;
      await first?.put('guard', new Uint8Array([1]));
      for (let round = 0; round < ROUNDS; round += 1) {
        const results = await Promise.allSettled(
          storages.map((storage, index) =>
            storage.conditionalBatch(
              [{ key: 'guard', expectedValue: new Uint8Array([1]) }],
              [{ type: 'put', key: 'shared', value: new Uint8Array([index]) }],
            ),
          ),
        );
        expect(
          results.flatMap((result) =>
            result.status === 'rejected' ? [(result.reason as Error).message] : [],
          ),
        ).toEqual([]);
        expect(results.map((result) => (result as PromiseFulfilledResult<boolean>).value)).toEqual(
          Array.from({ length: WRITERS }, () => true),
        );
      }
    } finally {
      await Promise.all(storages.map((storage) => storage[Symbol.asyncDispose]()));
    }
  });

  it('never aborts writers whose keys are disjoint (COR-3197)', async () => {
    // Each writer reads and writes only its own keys, as concurrent runs' checkpoints do, yet
    // under SERIALIZABLE alone Postgres aborts them with 40001: predicate locks are taken on
    // index pages, and one page holds every key of a small table. Every abort is a retry, so a
    // burst of disjoint writers could exhaust a writer's attempts (COR-3197). Locking only the
    // keys a batch touches lets disjoint writers run side by side without a retry.
    let retries = 0;
    const storages = Array.from(
      { length: WRITERS },
      () =>
        new PostgresStorage({
          url: live().url,
          table: 'weft_disjoint_kv',
          serializationRetry: {
            delay: async () => {
              retries += 1;
            },
          },
        }),
    );
    try {
      await Promise.all(
        storages.map(async (storage, index) => {
          for (let round = 0; round < ROUNDS * 10; round += 1) {
            const committed = await storage.conditionalBatch(
              [
                {
                  key: `own:${index}`,
                  expectedValue: round === 0 ? null : new Uint8Array([round]),
                },
              ],
              [
                { type: 'put', key: `own:${index}`, value: new Uint8Array([round + 1]) },
                { type: 'put', key: `event:${index}:${round}`, value: new Uint8Array([1]) },
              ],
            );
            expect(committed).toBe(true);
          }
        }),
      );
      expect(retries).toBe(0);
    } finally {
      await Promise.all(storages.map((storage) => storage[Symbol.asyncDispose]()));
    }
  });

  it('never deadlocks batches that touch overlapping keys in opposite orders (COR-3197)', async () => {
    let retries = 0;
    const storages = Array.from(
      { length: WRITERS },
      () =>
        new PostgresStorage({
          url: live().url,
          table: 'weft_overlap_kv',
          serializationRetry: {
            delay: async () => {
              retries += 1;
            },
          },
        }),
    );
    const keys = ['overlap:a', 'overlap:b', 'overlap:c'];
    try {
      await Promise.all(
        storages.map(async (storage, index) => {
          // Even writers list the keys ascending, odd writers descending.
          const ordered = index % 2 === 0 ? keys : keys.toReversed();
          for (let round = 0; round < ROUNDS * 10; round += 1) {
            const committed = await storage.conditionalBatch(
              [],
              ordered.map((key) => ({
                type: 'put' as const,
                key,
                value: new Uint8Array([index, round]),
              })),
            );
            expect(committed).toBe(true);
          }
        }),
      );
      expect(retries).toBe(0);
    } finally {
      await Promise.all(storages.map((storage) => storage[Symbol.asyncDispose]()));
    }
  });

  it('lets exactly one writer win a race on one existing key', async () => {
    const storages = Array.from(
      { length: WRITERS },
      () => new PostgresStorage({ url: live().url, table: 'weft_contended_kv' }),
    );
    try {
      await storages[0]?.put('turn', new Uint8Array([0]));
      const results = await Promise.all(
        storages.map((storage, index) =>
          storage.conditionalBatch(
            [{ key: 'turn', expectedValue: new Uint8Array([0]) }],
            [{ type: 'put', key: 'turn', value: new Uint8Array([index + 1]) }],
          ),
        ),
      );
      expect(results.filter(Boolean)).toHaveLength(1);
    } finally {
      await Promise.all(storages.map((storage) => storage[Symbol.asyncDispose]()));
    }
  });

  it('fails the condition of the losers when writers race to create one key', async () => {
    const storages = Array.from(
      { length: WRITERS },
      () => new PostgresStorage({ url: live().url, table: 'weft_contended_kv' }),
    );
    try {
      const [first] = storages;
      await first?.delete('claimed');
      const results = await Promise.allSettled(
        storages.map((storage, index) =>
          storage.conditionalBatch(
            [{ key: 'claimed', expectedValue: null }],
            [{ type: 'put', key: 'claimed', value: new Uint8Array([index]) }],
          ),
        ),
      );
      expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
      const outcomes = results.map((result) => (result as PromiseFulfilledResult<boolean>).value);
      expect(outcomes.filter(Boolean)).toHaveLength(1);
    } finally {
      await Promise.all(storages.map((storage) => storage[Symbol.asyncDispose]()));
    }
  });
});
