import {
  openPostgresTestDatabase,
  requireOpenedPostgresTestDatabase,
  trackPostgresPool,
} from '@lostgradient/testing/postgres-server';
import { afterAll, describe, expect, it, spyOn } from 'bun:test';
import { EventEmitter } from 'node:events';
import { Pool, type PoolClient } from 'pg';

import { storageScanWithMetadata, storageStat } from '@lostgradient/storage';
import { type PostgresPool } from '@lostgradient/storage/sql';
import {
  collect,
  bytes as encode,
  runBasicStorageContract,
  runStorageCapabilityConformance,
  runStorageWriteTimeContract,
} from '@lostgradient/storage/testing';
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { createPGliteTestFixture } from './pglite.test-support.ts';
import { PostgresStorage } from './postgres.ts';

const pgliteFixture = createPGliteTestFixture();

/**
 * Construct a PostgresStorage over the shared PGlite, resetting the table first so
 * each case starts from an empty store. `PostgresKeyValueStorage.#ensureTable`
 * creates the table on first use; truncating here is enough to isolate cases.
 */
async function createPgliteBackedPostgresStorage(): Promise<PostgresStorage> {
  await pgliteFixture.reset();
  return new PostgresStorage({ pool: pgliteFixture.pool });
}

runStorageCapabilityConformance('PostgresStorage', {
  create: createPgliteBackedPostgresStorage,
  // PostgresStorage always reports the production (primary-endpoint) capability
  // row, regardless of the injected backend. PGlite's in-process behavior is a
  // superset of these claims, so the behavioral cases pass.
  expected: {
    persistence: 'remote',
    readAfterWrite: 'linearizable',
    scanConsistency: 'snapshot',
    atomicBatch: true,
    conditionalBatch: true,
    conditionalBatchDeadline: true,
    boundedRangeDelete: true,
  },
});

runBasicStorageContract('PostgresStorage', { create: createPgliteBackedPostgresStorage });

// The fixture's reset creates the table in its older two-column shape when it is absent, so the
// first case here also proves the adapter adds `updated_at` to a table that lacks it.
runStorageWriteTimeContract('PostgresStorage', {
  create: async (now) => {
    await pgliteFixture.reset();
    return new PostgresStorage({ pool: pgliteFixture.pool, now });
  },
});

describe('PostgresStorage write times', () => {
  it('opens a table written before write times, keeps its rows readable, and stamps new writes', async () => {
    const database = pgliteFixture.database;
    await database.query('DROP TABLE IF EXISTS legacy_kv');
    await database.query(
      'CREATE TABLE legacy_kv (key TEXT COLLATE "C" PRIMARY KEY, value BYTEA NOT NULL)',
    );
    await database.query("INSERT INTO legacy_kv (key, value) VALUES ('memory:goals', 'old')");

    await using storage = new PostgresStorage({
      pool: pgliteFixture.pool,
      table: 'legacy_kv',
      now: () => 9_000,
    });
    expect(new TextDecoder().decode((await storage.get('memory:goals'))!)).toBe('old');
    expect(await storageStat(storage, 'memory:goals')).toEqual({ updatedAt: null });

    await storage.put('memory:preferences', encode('new'));
    const entries = await collect(storageScanWithMetadata(storage, 'memory:'));
    expect(entries.map(([key, , metadata]) => [key, metadata.updatedAt])).toEqual([
      ['memory:goals', null],
      ['memory:preferences', 9_000],
    ]);

    // A second adapter over the same table finds the column and keeps every recorded time.
    await using reopened = new PostgresStorage({
      pool: pgliteFixture.pool,
      table: 'legacy_kv',
      now: () => 10_000,
    });
    expect(await storageStat(reopened, 'memory:preferences')).toEqual({ updatedAt: 9_000 });
    await database.query('DROP TABLE legacy_kv');
  });
});

describe('PostgresStorage', () => {
  it('rejects PGlite fixture access outside its registered lifecycle', async () => {
    let initialize: (() => void | Promise<void>) | undefined;
    let dispose: (() => void | Promise<void>) | undefined;
    const fixture = createPGliteTestFixture({
      beforeAll(callback) {
        initialize = callback;
      },
      afterAll(callback) {
        dispose = callback;
      },
    });

    expect(() => fixture.database).toThrow('PGlite test fixture is not running');
    expect(await throwingRejectionOf(fixture.reset())).toThrow(
      'PGlite test fixture is not running',
    );

    await initialize?.();
    expect(fixture.database).toBeDefined();
    await fixture.reset();
    const poolResult = await fixture.pool.query('SELECT 1');
    expect(poolResult.rows).toHaveLength(1);
    const client = await fixture.pool.connect();
    const clientResult = await client.query('SELECT 1');
    expect(clientResult.rows).toHaveLength(1);
    client.release();
    await fixture.pool.end();

    await dispose?.();
    expect(() => fixture.database).toThrow('PGlite test fixture is not running');
    expect(await throwingRejectionOf(fixture.reset())).toThrow(
      'PGlite test fixture is not running',
    );
  });

  it('accepts an injected pool without a url', async () => {
    // The native pg adapter shares the injected-pool escape hatch: with a pool
    // supplied, `url` is optional and never touched. This is the papercut fix that
    // lets a caller reuse a shared application pool without a dummy connection
    // string.
    await using storage = new PostgresStorage({ pool: pgliteFixture.pool });
    await pgliteFixture.reset();
    await storage.put('k', encode('v'));
    expect(await storage.get('k')).toEqual(encode('v'));
  });

  it('throws a clear error when neither a url nor a pool is provided', () => {
    // Without a pool to reuse and no url to build one from, there is nothing to
    // connect to — fail loudly at construction rather than later on first use.
    expect(() => new PostgresStorage({})).toThrow(/either a `url`.*or a pre-built `pool`/);
  });

  // NB: binary/NUL round-trips, COLLATE "C" ordering, atomic batch, and
  // conditionalBatch are all exercised by the conformance runners above (shared
  // base logic, identical to neon.test.ts) — not re-tested here. The cases below
  // cover only what is UNIQUE to PostgresStorage: the schema-qualified story, the
  // injected-pool ownership contract, and the `pg` driver interop.

  it('lives in its own schema alongside app tables (schema option)', async () => {
    // The headline use case: point `schema` at a dedicated Weft schema so engine
    // state shares ONE database with the application's tables (atomic with app
    // writes, one PITR line). Prove the adapter actually writes to `weft.kv`, not
    // `public.kv`.
    await pgliteFixture.database.query('DROP SCHEMA IF EXISTS weft CASCADE');
    await using storage = new PostgresStorage({
      pool: pgliteFixture.pool,
      schema: 'weft',
    });
    await storage.put('k', encode('v'));
    expect(await storage.get('k')).toEqual(encode('v'));

    const qualified = await pgliteFixture.database.query('SELECT count(*)::int AS n FROM weft.kv');
    expect((qualified.rows[0] as { n: number }).n).toBe(1);
  });

  it('does NOT close an injected (caller-owned) pool on async dispose', async () => {
    // Ownership stays with the caller for an injected pool — disposing one
    // PostgresStorage must not tear out a pool shared by other consumers.
    let endCalled = false;
    const stubPool: PostgresPool = {
      query: async () => ({ rows: [] }),
      connect: async () => ({ query: async () => ({ rows: [] }), release: () => {} }),
      end: async () => {
        endCalled = true;
      },
    };
    const storage = new PostgresStorage({ pool: stubPool });
    await storage[Symbol.asyncDispose]();
    expect(endCalled).toBe(false);
  });

  it('closes an owned pool built via the injected poolFactory on async dispose', async () => {
    // The poolFactory seam constructs an owned pool; disposal must close it
    // exactly once. This covers the owned-pool teardown path without importing the
    // real pg driver or contacting any network.
    let endCalls = 0;
    const ownedPool: PostgresPool = {
      query: async () => ({ rows: [] }),
      connect: async () => ({ query: async () => ({ rows: [] }), release: () => {} }),
      end: async () => {
        endCalls += 1;
      },
    };
    const storage = new PostgresStorage(
      { url: 'postgresql://user:pass@localhost/db' },
      () => ownedPool,
    );
    await storage[Symbol.asyncDispose]();
    expect(endCalls).toBe(1);
  });

  it('resolves a Pool constructor from the real `pg` default export (CJS-interop pin)', async () => {
    // The default pool factory relies on `import('pg').then(({ default: pg }) =>
    // new pg.Pool(...))`. If pg's CJS/ESM interop shape ever shifts, that breaks at
    // runtime for real users only — this pins it against the actual installed
    // driver. Constructing a Pool opens no socket, and end() on a never-queried
    // pool resolves cleanly, so this needs no database.
    const { default: pg } = await import('pg');
    expect(typeof pg.Pool).toBe('function');
    const pool = new pg.Pool({ connectionString: 'postgresql://u:p@localhost:5432/db' });
    await pool.end();
  });
});

// Opened at load, before any hook is timed — see `openPostgresTestDatabase`. Skip only
// when no database is obtainable at all — neither a supplied `WEFT_TEST_POSTGRES_URL`
// nor the client binaries to spawn a disposable cluster. Where a database exists this
// suite must run: it is the only place the real `pg` wire protocol is exercised end to
// end.
const database = await openPostgresTestDatabase();

describe.skipIf(database === null)('PostgresStorage (live pg)', () => {
  const live = () => requireOpenedPostgresTestDatabase(database);
  afterAll(() => live()[Symbol.asyncDispose]());
  // A dedicated table so a mistakenly-supplied production URL can't be wiped by the
  // reset below — and so the live suite exercises the `table` option over the real
  // driver for free.
  const LIVE_TABLE = 'weft_test_kv';

  async function createLivePostgresStorage(now?: () => number): Promise<PostgresStorage> {
    const storage = new PostgresStorage({
      url: live().url,
      table: LIVE_TABLE,
      ...(now === undefined ? {} : { now }),
    });
    // Reset only this suite's table so each case starts from an empty store.
    await storage.put('__reset__', new Uint8Array([0]));
    await storage.deletePrefix('');
    return storage;
  }

  runStorageWriteTimeContract('PostgresStorage (live pg)', { create: createLivePostgresStorage });

  it('round-trips put/get and scan over the real driver', async () => {
    await using storage = await createLivePostgresStorage();
    await storage.put('live:a', encode('a'));
    await storage.put('live:b', encode('b'));
    expect(await storage.get('live:a')).toEqual(encode('a'));
    const keys: string[] = [];
    for await (const key of storage.keys('live:')) {
      keys.push(key);
    }
    expect(keys).toEqual(['live:a', 'live:b']);
    await storage.deletePrefix('live:');
  });

  it('records and reads write times over the real driver, which returns BIGINT as text', async () => {
    let clock = 1_762_101_900_000;
    await using storage = new PostgresStorage({
      url: live().url,
      table: LIVE_TABLE,
      now: () => clock,
    });
    await storage.put('time:a', encode('a'));
    clock += 60_000;
    await storage.batch([{ type: 'put', key: 'time:b', value: encode('b') }]);

    expect(await storageStat(storage, 'time:a')).toEqual({ updatedAt: 1_762_101_900_000 });
    const entries = await collect(storageScanWithMetadata(storage, 'time:'));
    expect(entries.map(([key, , metadata]) => [key, metadata.updatedAt])).toEqual([
      ['time:a', 1_762_101_900_000],
      ['time:b', 1_762_101_960_000],
    ]);
    await storage.deletePrefix('time:');
  });

  it('applies a mixed batch as one atomic transaction over the real driver', async () => {
    await using storage = await createLivePostgresStorage();
    await storage.put('batch:gone', encode('seed'));
    await storage.batch([
      { type: 'put', key: 'batch:kept', value: encode('value') },
      { type: 'delete', key: 'batch:gone' },
    ]);
    expect(await storage.get('batch:kept')).toEqual(encode('value'));
    expect(await storage.get('batch:gone')).toBeNull();
    await storage.deletePrefix('batch:');
  });

  it('rejects and rolls back a conditional write whose deadline expires while blocked', async () => {
    await using storage = await createLivePostgresStorage();
    await storage.put('session', encode('active'));
    await storage.put('grant', encode('old'));
    const pool = trackPostgresPool(new Pool({ connectionString: live().url }));
    const locker = await pool.pool.connect();
    let pending: Promise<boolean> | undefined;
    try {
      await locker.query('BEGIN');
      await locker.query(`SELECT key FROM ${LIVE_TABLE} WHERE key = $1 FOR UPDATE`, ['grant']);
      const deadline = Date.now() + 2_000;
      pending = storage.conditionalBatch(
        [{ key: 'session', expectedValue: encode('active') }],
        [
          { type: 'put', key: 'grant', value: encode('new') },
          { type: 'put', key: 'code', value: encode('new') },
        ],
        deadline,
      );
      await waitUntil(
        async () => {
          const result = await pool.pool.query(
            `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE $1) AS blocked`,
            [`INSERT INTO "%${LIVE_TABLE}%`],
          );
          return result.rows[0].blocked === true;
        },
        { message: 'conditional write to wait for its locked row' },
      );
      await waitUntil(() => Date.now() >= deadline, { message: 'transaction deadline to expire' });
      await locker.query('COMMIT');
      expect(await pending).toBe(false);
      expect(await storage.get('grant')).toEqual(encode('old'));
      expect(await storage.get('code')).toBeNull();
    } finally {
      await locker.query('ROLLBACK');
      locker.release();
      if (pending) await pending;
      await pool.end();
    }
  });

  /**
   * COR-2004: `Pool#end()` resolves as soon as the pool has handed every idle client to
   * `client.end()`, which only sends the terminate message. The sockets close later, so a
   * database stopped right after a disposed storage still had live backends to terminate, and
   * the client that the server killed first (57P01) surfaced as an unhandled pool error.
   */
  describe('disposing an owned pool', () => {
    it('resolves only after every pooled client has closed its connection', async () => {
      const connected: PoolClient[] = [];
      const ended = new Set<PoolClient>();
      const emit = spyOn(Pool.prototype, 'emit');
      const storage = new PostgresStorage({ url: live().url, table: LIVE_TABLE });
      emit.mockImplementation(function (this: Pool, event: string | symbol, ...rest: unknown[]) {
        if (event === 'connect') {
          const client = rest[0] as PoolClient;
          connected.push(client);
          client.once('end', () => ended.add(client));
        }
        return EventEmitter.prototype.emit.call(this, event, ...rest);
      });
      try {
        // Concurrent first uses open more than one pooled connection.
        await Promise.all(Array.from({ length: 4 }, (_, index) => storage.get(`dispose:${index}`)));
        expect(connected.length).toBeGreaterThan(0);

        await storage[Symbol.asyncDispose]();

        expect(ended.size).toBe(connected.length);
      } finally {
        emit.mockRestore();
      }
    });

    // The same race for a pool a suite opens beside the storage: an admin pool whose
    // `end()` resolved with a socket still closing lost it to the cluster `afterAll` stops,
    // and the 57P01 failed the slow lane as an unhandled error between tests. A raw
    // `pool.end()` leaves `ended` short here; the tracked one waits for every socket.
    it('ends a pool a suite opens itself only after its connections have closed', async () => {
      const tracked = trackPostgresPool(new Pool({ connectionString: live().url }));
      const connected = new Set<PoolClient>();
      const ended = new Set<PoolClient>();
      const errors: unknown[] = [];
      tracked.pool.on('connect', (client) => {
        connected.add(client);
        client.once('end', () => ended.add(client));
      });
      tracked.pool.on('error', (error) => errors.push(error));
      await Promise.all(Array.from({ length: 4 }, () => tracked.pool.query('SELECT 1')));
      expect(connected.size).toBeGreaterThan(0);

      await tracked.end();

      expect(ended.size).toBe(connected.size);
      expect(errors).toEqual([]);
    });
  });
});
