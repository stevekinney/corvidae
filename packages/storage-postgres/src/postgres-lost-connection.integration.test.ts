/**
 * Real connections that drop under the adapter's own pool. An error event nobody takes fails the
 * test that is running, so each case also shows that a drop leaves the process alone.
 */
import { bytes as encode } from '@lostgradient/storage/testing';
import {
  openPostgresTestDatabase,
  requireOpenedPostgresTestDatabase,
} from '@lostgradient/testing/postgres-server';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterAll, describe, expect, it } from 'bun:test';
import { Pool, type PoolClient } from 'pg';

import { PostgresStorage } from './postgres.ts';

const database = await openPostgresTestDatabase();

describe.skipIf(database === null)('PostgresStorage when its connection drops', () => {
  const live = () => requireOpenedPostgresTestDatabase(database);
  afterAll(() => live()[Symbol.asyncDispose]());

  let tables = 0;
  function open(url = live().url): { storage: PostgresStorage; table: string } {
    tables += 1;
    const table = `lost_connection_${tables}`;
    return { storage: new PostgresStorage({ url, table }), table };
  }

  /** `work` with a connection of its own, and one more to look at the server's activity with. */
  async function withAdministrator(
    work: (client: PoolClient, watcher: Pool) => Promise<void>,
  ): Promise<void> {
    const pool = new Pool({ connectionString: live().url });
    try {
      const client = await pool.connect();
      try {
        await work(client, pool);
      } finally {
        client.release(true);
      }
    } finally {
      await pool.end();
    }
  }

  async function anyBackend(watcher: Pool, where: string): Promise<boolean> {
    const { rows } = await watcher.query(
      `SELECT 1 FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND ${where}`,
    );
    return rows.length > 0;
  }

  const terminate = (watcher: Pool, where: string) =>
    watcher.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
       WHERE pid <> pg_backend_pid() AND datname = current_database() AND ${where}`,
    );

  it('refuses a write whose transaction loses its connection, and writes the next', async () => {
    const { storage, table } = open();
    const before = encode('before');
    await storage.put('held', before);
    await withAdministrator(async (client, watcher) => {
      await client.query('BEGIN');
      await client.query(`SELECT 1 FROM ${table} WHERE key = 'held' FOR UPDATE`);
      const refused = storage
        .conditionalBatch(
          [{ key: 'held', expectedValue: before }],
          [{ type: 'put', key: 'held', value: encode('after') }],
        )
        .catch((error: unknown) => error);
      const waiting = `wait_event_type = 'Lock' AND query LIKE '%${table}%'`;
      await waitUntil(() => anyBackend(watcher, waiting), {
        message: 'the write to wait for the lock',
      });
      await terminate(watcher, waiting);
      expect(await refused).toMatchObject({
        code: 'STORAGE_UNAVAILABLE',
        cause: { code: '57P01' },
      });
      await client.query('ROLLBACK');
    });
    expect(await storage.get('held')).toEqual(before);
    await storage.put('held', encode('next'));
    expect(await storage.get('held')).toEqual(encode('next'));
    await storage[Symbol.asyncDispose]();
  });

  it('leaves a transaction past its timeout its own error, and writes the next', async () => {
    const { storage: first, table } = open();
    const before = encode('before');
    await first.put('held', before);
    const storage = new PostgresStorage({ url: live().url, table });
    await withAdministrator(async (client) => {
      // Only a connection opened while this holds has the limit, which is the one that must meet it.
      const name = client.escapeIdentifier(new URL(live().url).pathname.slice(1));
      await client.query(`ALTER DATABASE ${name} SET transaction_timeout = '300ms'`);
      await client.query('BEGIN');
      await client.query(`SELECT 1 FROM ${table} WHERE key = 'held' FOR UPDATE`);
      const refused = await storage
        .conditionalBatch(
          [{ key: 'held', expectedValue: before }],
          [{ type: 'put', key: 'held', value: encode('after') }],
        )
        .catch((error: unknown) => error);
      expect(refused).toHaveProperty('code', '25P04');
      await client.query('ROLLBACK');
      await client.query(`ALTER DATABASE ${name} RESET transaction_timeout`);
    });
    expect(await first.get('held')).toEqual(before);
    // The server closed that connection, and the pool must not hand it out again.
    await storage.put('held', encode('next'));
    expect(await storage.get('held')).toEqual(encode('next'));
    await storage[Symbol.asyncDispose]();
    await first[Symbol.asyncDispose]();
  });

  it('goes on after its idle connection was closed by the server', async () => {
    const { storage, table } = open();
    await storage.put('a', encode('1'));
    await withAdministrator(async (_client, watcher) => {
      const idle = `state = 'idle' AND query LIKE '%${table}%'`;
      await terminate(watcher, idle);
      await waitUntil(async () => !(await anyBackend(watcher, idle)), {
        message: 'the idle connection to go',
      });
    });
    // The socket may close under this write, which is refused then, or before it.
    await storage.put('a', encode('2')).catch((error: unknown) => {
      expect(error).toHaveProperty('code', 'STORAGE_UNAVAILABLE');
    });
    await storage.put('a', encode('3'));
    expect(await storage.get('a')).toEqual(encode('3'));
    await storage[Symbol.asyncDispose]();
  });

  it('reports a server that refuses the connection', async () => {
    const { storage } = open('postgresql://postgres@127.0.0.1:1/none');
    expect(await storage.get('a').catch((error: unknown) => error)).toMatchObject({
      code: 'STORAGE_UNAVAILABLE',
      cause: { code: 'ECONNREFUSED' },
    });
    await storage[Symbol.asyncDispose]();
  });

  it('reports a server with no connection left', async () => {
    await withAdministrator(async (client) => {
      await client.query('CREATE ROLE crowded LOGIN CONNECTION LIMIT 0');
    });
    const url = new URL(live().url);
    url.username = 'crowded';
    const { storage } = open(url.href);
    try {
      expect(await storage.get('a').catch((error: unknown) => error)).toMatchObject({
        code: 'STORAGE_UNAVAILABLE',
        cause: { code: '53300' },
      });
    } finally {
      await storage[Symbol.asyncDispose]();
      await withAdministrator(async (client) => void (await client.query('DROP ROLE crowded')));
    }
  });

  it('leaves a wrong database name its own error', async () => {
    const url = new URL(live().url);
    url.pathname = '/no_such_database';
    const { storage } = open(url.href);
    expect(await storage.get('a').catch((error: unknown) => error)).toHaveProperty('code', '3D000');
    await storage[Symbol.asyncDispose]();
  });
});
