import { createPostgresTestServer, trackPostgresPool } from '@lostgradient/testing/postgres-server';
import { runSuiteInWorkerd } from '@lostgradient/workerd-testing';
import { Pool as NeonPool, neonConfig } from '@neondatabase/serverless';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Pool, type PoolConfig, type QueryResult } from 'pg';

import { createNeonTestProxy } from '../../storage-neon/src/neon-proxy.test-support.ts';
import {
  describeSqlContract,
  dropTables,
  failureOf,
  migrations,
  rowsOf,
  spend,
  statement,
} from './fixtures/sql.test-support.ts';
import { BatchRefused, migrate, type SqlDatabase } from './sql/index.ts';
import { transactionalDatabase } from './sql/postgres-transactions.ts';
import { postgresDatabase } from './sql/postgres.ts';

await runSuiteInWorkerd({
  suite: new URL('./sql.workerd-suite.ts', import.meta.url).pathname,
  d1Databases: ['DB'],
});

const server = await createPostgresTestServer();
const administrator = trackPostgresPool(new Pool({ connectionString: server.url }));
const proxy = createNeonTestProxy({ host: server.host, port: server.port });
const neonDefaults = {
  wsProxy: neonConfig.wsProxy,
  useSecureWebSocket: neonConfig.useSecureWebSocket,
  pipelineConnect: neonConfig.pipelineConnect,
};
Object.assign(neonConfig, {
  wsProxy: () => proxy.address,
  useSecureWebSocket: false,
  pipelineConnect: false,
});
const cleanups: (() => Promise<unknown>)[] = [];
afterAll(async () => {
  for (const cleanup of cleanups) await cleanup();
  Object.assign(neonConfig, neonDefaults);
  await proxy[Symbol.asyncDispose]();
  await administrator.end();
  await server[Symbol.asyncDispose]();
});

type Client = {
  query(sql: string, parameters?: unknown[]): Promise<QueryResult>;
  release(destroy?: boolean): void;
  on(event: 'error', listener: (error: Error) => void): unknown;
  removeListener(event: 'error', listener: (error: Error) => void): unknown;
};

/** The pool with `query` replaced on each client it hands out. */
function intercepted(
  pool: Pool | NeonPool,
  query: (client: Client, sql: string, parameters?: unknown[]) => Promise<QueryResult>,
) {
  return {
    async connect(): Promise<Client> {
      const client = (await pool.connect()) as Client;
      return {
        query: (sql, parameters) => query(client, sql, parameters),
        release: (destroy) => client.release(destroy),
        on: (event, listener) => client.on(event, listener),
        removeListener: (event, listener) => client.removeListener(event, listener),
      };
    },
  };
}

for (const [name, open] of [
  ['pg', (options: PoolConfig) => new Pool(options)],
  // Neon's pool is the driver's own class over a WebSocket.
  ['neon', (options: PoolConfig) => new NeonPool(options)],
] as const) {
  // A schema of its own, since a supplied server may hold someone else's tables.
  const schema = `credentials_sql_${name}_${crypto.randomUUID().replaceAll('-', '')}`;
  const url = new URL(server.url);
  url.searchParams.set('options', `-c search_path=${schema} -c application_name=${schema}`);
  const connect = (max: number) => {
    const { pool, end } = trackPostgresPool(open({ connectionString: url.href, max }));
    return { pool, [Symbol.asyncDispose]: end };
  };
  const shared = connect(8);
  beforeAll(() => administrator.pool.query(`CREATE SCHEMA ${schema}`));
  cleanups.push(async () => {
    await shared[Symbol.asyncDispose]();
    await administrator.pool.query(`DROP SCHEMA ${schema} CASCADE`);
  });

  const fresh = async () => {
    const database = postgresDatabase(shared.pool);
    await dropTables(database);
    return database;
  };
  const withCodes = async (...codes: string[]) => {
    const database = await fresh();
    await migrate(database, migrations(database));
    await database.batch(
      codes.map((code) => statement(database, 'INSERT INTO codes (code) VALUES (?)', code)),
    );
    return database;
  };
  const openTransactions = async () => {
    const { rows } = await administrator.pool.query(
      "SELECT pid FROM pg_stat_activity WHERE application_name = $1 AND state LIKE 'idle in transaction%'",
      [schema],
    );
    return rows;
  };

  describeSqlContract(`Postgres through ${name}`, fresh);

  describe(`the Postgres adapter through ${name}`, () => {
    /** Two batches run through it both finish their first statement before either goes on. */
    const overlapping = (codes: unknown[]) => {
      const { promise, resolve } = Promise.withResolvers<void>();
      let waiting = 0;
      let connections = 0;
      const seen = new Map<Client, number>();
      return postgresDatabase({
        async connect() {
          connections += 1;
          const meets = connections <= 2;
          const client = await intercepted(shared.pool, async (inner, sql, parameters) => {
            try {
              const result = await inner.query(sql, parameters);
              const ran = (seen.get(client) ?? 0) + 1;
              seen.set(client, ran);
              // BEGIN is the first query.
              if (meets && ran === 2) {
                waiting += 1;
                if (waiting === 2) resolve();
                await promise;
              }
              return result;
            } catch (error) {
              codes.push((error as { code?: unknown }).code);
              throw error;
            }
          }).connect();
          return client;
        },
      });
    };

    test('AC6: the loser of an overlapping race is run again and meets its guard', async () => {
      await withCodes('one');
      const codes: unknown[] = [];
      const racing = overlapping(codes);
      const outcomes = await Promise.allSettled([
        racing.batch(spend(racing, 'one', 'left')),
        racing.batch(spend(racing, 'one', 'right')),
      ]);
      expect(codes).toEqual(['40001', '23514']);
      const rejected = outcomes.filter((outcome) => outcome.status === 'rejected');
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(BatchRefused);
      expect(await openTransactions()).toEqual([]);
    });

    test('runs a batch again when it was the victim of a deadlock', async () => {
      const database = await withCodes('one', 'two');
      const codes: unknown[] = [];
      const racing = overlapping(codes);
      const mark = (code: string) =>
        statement(database, 'UPDATE codes SET used_at = 1 WHERE code = ?', code);
      await Promise.all([
        racing.batch([mark('one'), mark('two')]),
        racing.batch([mark('two'), mark('one')]),
      ]);
      expect(codes[0]).toBe('40P01');
      expect(await openTransactions()).toEqual([]);
    });

    test('leaves its only client clean after a failure and a refusal', async () => {
      await withCodes();
      await using single = connect(1);
      const database = postgresDatabase(single.pool);
      const serverProcess = () => rowsOf(database, 'SELECT pg_backend_pid() AS pid');
      const before = await serverProcess();
      const failure = await failureOf(
        database.batch([statement(database, 'INSERT INTO missing VALUES (1)')]),
      );
      expect(failure).toHaveProperty('code', '42P01');
      expect(await failureOf(database.batch(spend(database, 'none', 'note')))).toBeInstanceOf(
        BatchRefused,
      );
      expect(await openTransactions()).toEqual([]);
      expect(await serverProcess()).toEqual(before);
    });

    /** Ends the server side of `client`'s connection and waits until the client knows. */
    const drop = async (client: Client, pid: unknown) => {
      const { promise, resolve } = Promise.withResolvers<void>();
      client.on('error', () => resolve());
      await administrator.pool.query('SELECT pg_terminate_backend($1)', [pid]);
      await promise;
    };

    for (const [moment, kept] of [
      ['before', []],
      ['after', [{ body: 'note' }]],
    ] as const)
      test(`a connection lost ${moment} the commit rejects once and isn't reused`, async () => {
        await withCodes('one');
        await using single = connect(1);
        let commits = 0;
        const faulty: SqlDatabase = postgresDatabase(
          intercepted(single.pool, async (client, sql, parameters) => {
            if (sql !== 'COMMIT') return client.query(sql, parameters);
            commits += 1;
            const { rows } = await client.query('SELECT pg_backend_pid() AS pid');
            if (moment === 'after') await client.query(sql);
            await drop(client, rows[0].pid);
            return client.query(sql);
          }),
        );
        const failure = await failureOf(faulty.batch(spend(faulty, 'one', 'note')));
        expect(failure).toBeInstanceOf(Error);
        expect(failure).not.toBeInstanceOf(BatchRefused);
        expect(commits).toBe(1);
        // The pool holds one client, so this only answers if the lost one was closed.
        const database = postgresDatabase(single.pool);
        expect(await rowsOf(database, 'SELECT body FROM notes')).toEqual([...kept]);
        expect(await openTransactions()).toEqual([]);
      });

    test('a connection lost during a statement rejects the batch and keeps nothing', async () => {
      await withCodes();
      await using single = connect(1);
      const database = postgresDatabase(single.pool);
      const failure = await failureOf(
        database.batch([
          statement(database, 'INSERT INTO notes (body) VALUES (?)', 'lost'),
          statement(database, 'SELECT pg_terminate_backend(pg_backend_pid())'),
        ]),
      );
      expect(failure).toBeInstanceOf(Error);
      expect(await rowsOf(database, 'SELECT body FROM notes')).toEqual([]);
    });

    test('a bigint too large for a number rejects before the commit', async () => {
      const database = await withCodes();
      const failure = await failureOf(
        database.batch([
          statement(database, 'INSERT INTO notes (body) VALUES (?)', 'lost'),
          statement(database, 'SELECT 9007199254740993 AS large'),
        ]),
      );
      expect(failure).toBeInstanceOf(RangeError);
      expect(await rowsOf(database, 'SELECT body FROM notes')).toEqual([]);
    });

    test('one statement text with two commands rejects and keeps nothing', async () => {
      const database = await withCodes();
      const failure = await failureOf(
        database.batch([
          statement(database, 'INSERT INTO notes (body) VALUES (1); INSERT INTO notes VALUES (2)'),
        ]),
      );
      expect(failure).toEqual(new TypeError('Each SQL statement holds exactly one command.'));
      expect(await rowsOf(database, 'SELECT body FROM notes')).toEqual([]);
    });

    test('AC2: counts the rows a MERGE changed', async () => {
      const database = await withCodes('one', 'two');
      const [merged] = await database.batch([
        statement(
          database,
          "MERGE INTO codes USING (VALUES ('one'), ('new')) AS given (code) ON codes.code = given.code WHEN MATCHED THEN UPDATE SET used_at = 1 WHEN NOT MATCHED THEN INSERT (code) VALUES (given.code)",
        ),
      ]);
      expect(merged.changedRows).toBe(2);
    });

    test('AC5: modules that start in separate pools at once all migrate a fresh database', async () => {
      await using pools = new AsyncDisposableStack();
      // Without a wait the reruns go in step, which is when runs would keep rolling each other back.
      const databases = Array.from({ length: 5 }, () =>
        transactionalDatabase(pools.use(connect(1)).pool, {
          wait: async () => {},
          random: () => 0,
        }),
      );
      const modules = databases.map((database, module) =>
        Array.from({ length: 4 }, (_, step) => ({
          id: `module-${module}-00${step}`,
          statements: [statement(database, 'SELECT 1')],
        })),
      );
      // One start may get lucky, so there are enough of them that a missing lock shows.
      for (let start = 0; start < 20; start += 1) {
        const database = await fresh();
        await Promise.all(databases.map((each, module) => migrate(each, modules[module])));
        expect(await rowsOf(database, 'SELECT id FROM credentials_migrations')).toHaveLength(20);
      }
    });

    test('AC5: runs that start on an empty database at once all succeed', async () => {
      const database = await fresh();
      await Promise.all(Array.from({ length: 8 }, () => migrate(database, migrations(database))));
      expect(await rowsOf(database, 'SELECT id FROM credentials_migrations')).toHaveLength(2);
    });
  });
}
