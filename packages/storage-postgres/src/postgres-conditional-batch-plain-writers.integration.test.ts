import {
  openPostgresTestDatabase,
  requireOpenedPostgresTestDatabase,
} from '@lostgradient/testing/postgres-server';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterAll, describe, expect, it } from 'bun:test';
import { Client } from 'pg';
import { PostgresStorage } from './postgres.ts';

// Opened at load, before any hook is timed — see `openPostgresTestDatabase`.
const database = await openPostgresTestDatabase();

const TABLE = 'weft_plain_writers_kv';
const bytes = (...values: number[]) => new Uint8Array(values);

/**
 * A compare-and-swap runs at READ COMMITTED behind key locks, so a plain write that is in flight
 * when its condition is read must not be lost (COR-3197). The old SERIALIZABLE path aborted such a
 * batch; here the batch has to wait for the plain write and then fail its condition.
 */
describe.skipIf(database === null)('PostgresStorage conditionalBatch against a plain write', () => {
  const live = () => requireOpenedPostgresTestDatabase(database);
  afterAll(() => live()[Symbol.asyncDispose]());

  /** Opens a storage, a raw connection that plays the plain writer, and one that watches locks. */
  async function setup() {
    const storage = new PostgresStorage({ url: live().url, table: TABLE });
    await storage.put('__setup__', bytes(0));
    const writer = new Client({ connectionString: live().url });
    const observer = new Client({ connectionString: live().url });
    await Promise.all([writer.connect(), observer.connect()]);
    const dispose = async () => {
      await Promise.all([writer.end(), observer.end(), storage[Symbol.asyncDispose]()]);
    };
    /** Waits until a backend is blocked on a lock while running a statement containing `text`. */
    const untilBlockedOn = (text: string) =>
      waitUntil(
        async () => {
          const result = await observer.query(
            `SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE $1 AND pid <> pg_backend_pid()`,
            [`%${text}%`],
          );
          return result.rows.length > 0;
        },
        { message: `a backend blocked on a lock in "${text}"` },
      );
    return { storage, writer, untilBlockedOn, dispose };
  }

  it('waits for an in-flight plain write to a conditioned row, then fails the condition', async () => {
    const { storage, writer, untilBlockedOn, dispose } = await setup();
    try {
      await storage.put('existing', bytes(1));
      await writer.query('BEGIN');
      await writer.query(`UPDATE ${TABLE} SET value = $1 WHERE key = 'existing'`, [bytes(2)]);

      const swap = storage.conditionalBatch(
        [{ key: 'existing', expectedValue: bytes(1) }],
        [{ type: 'put', key: 'existing', value: bytes(3) }],
      );
      await untilBlockedOn('FOR UPDATE');
      await writer.query('COMMIT');

      expect(await swap).toBe(false);
      expect(await storage.get('existing')).toEqual(bytes(2));
    } finally {
      await dispose();
    }
  });

  it('fails a create-if-absent when a plain write creates the key first', async () => {
    const { storage, writer, untilBlockedOn, dispose } = await setup();
    try {
      await writer.query('BEGIN');
      await writer.query(`INSERT INTO ${TABLE} (key, value) VALUES ('created', $1)`, [bytes(2)]);

      const swap = storage.conditionalBatch(
        [{ key: 'created', expectedValue: null }],
        [{ type: 'put', key: 'created', value: bytes(3) }],
      );
      await untilBlockedOn('ON CONFLICT');
      await writer.query('COMMIT');

      expect(await swap).toBe(false);
      expect(await storage.get('created')).toEqual(bytes(2));
    } finally {
      await dispose();
    }
  });
});
