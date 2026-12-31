import type { D1Database } from '@cloudflare/workers-types';
import type { Pool as NeonPool } from '@neondatabase/serverless';
import { describe, expect, expectTypeOf, spyOn, test } from 'bun:test';
import type { Pool } from 'pg';

import { exports } from '../package.json';
import { failureOf } from './fixtures/sql.test-support.ts';
import { d1Database } from './sql/d1.ts';
import { guard, migrate, type SqlDatabase, type SqlStatement } from './sql/index.ts';
import { transactionalDatabase } from './sql/postgres-transactions.ts';
import { postgresDatabase } from './sql/postgres.ts';

test('AC1: both adapters take the real bindings and return the database type', () => {
  expectTypeOf(d1Database).toBeCallableWith({} as D1Database);
  expectTypeOf(postgresDatabase).toBeCallableWith({} as Pool);
  expectTypeOf(postgresDatabase).toBeCallableWith({} as NeonPool);
  expectTypeOf<ReturnType<typeof d1Database>>().toEqualTypeOf<SqlDatabase>();
  expectTypeOf<ReturnType<typeof postgresDatabase>>().toEqualTypeOf<SqlDatabase>();
});

test('AC1: the entries export exactly the published names', async () => {
  const names = async (entry: './sql' | './sql/d1' | './sql/postgres') =>
    Object.keys(await import(new URL(`../${exports[entry]}`, import.meta.url).href)).toSorted();
  expect(await names('./sql')).toEqual(['BatchRefused', 'guard', 'migrate']);
  expect(await names('./sql/d1')).toEqual(['d1Database']);
  expect(await names('./sql/postgres')).toEqual(['postgresDatabase']);
});

describe('AC7: the package bundle', () => {
  const DRIVER = /^(?:pg|@neondatabase\/serverless|@cloudflare\/.*|cloudflare:.*)(?:\/|$)/;

  /** Every driver or Cloudflare specifier reachable from the entry, through all of its imports. */
  async function driversOf(entrypoint: string): Promise<string[]> {
    const found = new Set<string>();
    const result = await Bun.build({
      entrypoints: [entrypoint],
      target: 'node',
      plugins: [
        {
          name: 'record drivers',
          setup(build) {
            build.onResolve({ filter: DRIVER }, ({ path }) => {
              found.add(path);
              return { path, external: true };
            });
          },
        },
      ],
    });
    expect(result.success).toBe(true);
    return [...found];
  }

  for (const [entry, path] of Object.entries(exports))
    test(`${entry} imports no database driver and no Cloudflare module`, async () => {
      expect(await driversOf(new URL(`../${path}`, import.meta.url).pathname)).toEqual([]);
    });

  test('the check sees a driver that is imported', async () => {
    const control = new URL('./sql.integration.test.ts', import.meta.url).pathname;
    expect(await driversOf(control)).toContain('pg');
    const worker = new URL('./sql.workerd-suite.ts', import.meta.url).pathname;
    expect(await driversOf(worker)).toContain('cloudflare:workers');
  });
});

describe('input', () => {
  /** Fails the test when anything reaches the database. */
  const untouched: SqlDatabase = postgresDatabase({
    connect: () => Promise.reject(new Error('The database was reached.')),
  });

  test('a malformed statement is refused before the database is reached', async () => {
    for (const malformed of [
      { sql: ' ', parameters: [] },
      { sql: 'SELECT 1' },
      { sql: 'SELECT $1', parameters: [undefined] },
      { sql: 'SELECT $1', parameters: [Number.NaN] },
      { sql: 'SELECT $1', parameters: [new Date(0)] },
    ] as unknown as SqlStatement[])
      expect(await failureOf(untouched.batch([malformed]))).toBeInstanceOf(TypeError);
  });

  test('a migration without an id, or with one used twice, is refused before anything runs', async () => {
    for (const ids of [[''], ['codes-001', 'codes-001']])
      expect(
        await failureOf(
          migrate(
            untouched,
            ids.map((id) => ({ id, statements: [] })),
          ),
        ),
      ).toBeInstanceOf(TypeError);
  });

  test('a guard needs a known dialect', () => {
    expect(() =>
      guard('mysql' as SqlDatabase['dialect'], { sql: '1 = 1', parameters: [] }),
    ).toThrow(TypeError);
  });

  test('a guard keeps its condition as it was when it was called', () => {
    const condition = { sql: 'used = $1', parameters: ['called'] };
    const statement = guard('postgres', condition);
    condition.parameters[0] = 'changed';
    expect(statement.parameters).toEqual(['called']);
  });
});

describe('the client goes back to the pool', () => {
  const failed = (code: string) => Object.assign(new Error(code), { code });
  const one = [{ sql: 'SELECT 1', parameters: [] }];

  /** A pool whose clients fail as `fail` says, with what each was asked and how it was released. */
  function scripted(fail: (sql: string, client: number) => Error | undefined) {
    const asked: string[][] = [];
    const released: unknown[][] = [];
    const listeners: number[] = [];
    const waits: { milliseconds: number; clientsOut: number }[] = [];
    const database = transactionalDatabase(
      {
        async connect() {
          const index = asked.length;
          asked.push([]);
          released.push([]);
          listeners.push(0);
          return {
            async query(sql) {
              asked[index].push(sql);
              const error = fail(sql, index);
              if (error) throw error;
              return { command: 'SELECT', rowCount: 0, rows: [], fields: [] };
            },
            release: (destroy) => void released[index].push(destroy),
            on: () => (listeners[index] += 1),
            removeListener: () => (listeners[index] -= 1),
          };
        },
      },
      {
        random: () => 0.5,
        async wait(milliseconds) {
          const clientsOut = released.filter((calls) => calls.length === 0).length;
          waits.push({ milliseconds, clientsOut });
        },
      },
    );
    return { database, asked, released, listeners, waits };
  }
  const BEGIN = 'BEGIN ISOLATION LEVEL SERIALIZABLE';

  test('open, once and without our listener, after a commit', async () => {
    const pool = scripted(() => undefined);
    await pool.database.batch(one);
    expect(pool.asked).toEqual([[BEGIN, 'SELECT 1', 'COMMIT']]);
    expect(pool.released).toEqual([[false]]);
    expect(pool.listeners).toEqual([0]);
  });

  for (const step of [BEGIN, 'SELECT 1', 'COMMIT']) {
    test(`open when ${step} fails and the rollback is confirmed`, async () => {
      const error = failed('22000');
      const pool = scripted((sql) => (sql === step ? error : undefined));
      expect(await failureOf(pool.database.batch(one))).toBe(error);
      expect(pool.asked[0].at(-1)).toBe('ROLLBACK');
      expect(pool.released).toEqual([[false]]);
      expect(pool.listeners).toEqual([0]);
    });

    test(`to be closed when ${step} fails and the rollback does too`, async () => {
      const error = failed('ECONNRESET');
      const pool = scripted((sql) =>
        sql === step ? error : sql === 'ROLLBACK' ? failed('rollback') : undefined,
      );
      expect(await failureOf(pool.database.batch(one))).toBe(error);
      expect(pool.released).toEqual([[true]]);
      // A closing connection may still report an error, which must not end the process.
      expect(pool.listeners).toEqual([1]);
    });
  }

  test('three reruns follow a serialization failure at the commit, and then its error', async () => {
    const pool = scripted((sql) => (sql === 'COMMIT' ? failed('40001') : undefined));
    expect(await failureOf(pool.database.batch(one))).toHaveProperty('code', '40001');
    expect(pool.released).toEqual([[false], [false], [false], [false]]);
  });

  test('each rerun first waits a random part of a growing time, holding no client', async () => {
    const pool = scripted((sql) => (sql === 'COMMIT' ? failed('40P01') : undefined));
    await failureOf(pool.database.batch(one));
    expect(pool.waits).toEqual([
      { milliseconds: 12.5, clientsOut: 0 },
      { milliseconds: 25, clientsOut: 0 },
      { milliseconds: 50, clientsOut: 0 },
    ]);
  });

  test('the published adapter waits on the clock, for as long as chance says', async () => {
    const waits: unknown[] = [];
    const chances = [0.2, 0.9, 0.4];
    const random = spyOn(Math, 'random').mockImplementation(() => chances.shift()!);
    const timer = spyOn(globalThis, 'setTimeout').mockImplementation(((
      done: () => void,
      milliseconds: number,
    ) => {
      waits.push(milliseconds);
      done();
    }) as unknown as typeof setTimeout);
    try {
      const database = postgresDatabase({
        connect: async () => ({
          async query(sql) {
            if (sql === 'COMMIT') throw failed('40001');
            return { command: 'SELECT', rowCount: 0, rows: [], fields: [] };
          },
          release: () => {},
        }),
      });
      expect(await failureOf(database.batch(one))).toHaveProperty('code', '40001');
    } finally {
      random.mockRestore();
      timer.mockRestore();
    }
    expect(waits).toEqual([5, 45, 40]);
  });

  test('nothing waits for another failure, and an empty batch takes no client', async () => {
    const pool = scripted((sql) => (sql === 'COMMIT' ? failed('22000') : undefined));
    await failureOf(pool.database.batch(one));
    expect(pool.waits).toEqual([]);
    expect(await pool.database.batch([])).toEqual([]);
    expect(pool.asked).toHaveLength(1);
  });

  test('the third rerun can still succeed, with the same statements', async () => {
    const pool = scripted((sql, client) =>
      sql === 'COMMIT' && client < 3 ? failed('40001') : undefined,
    );
    const statements = [{ sql: 'SELECT 1', parameters: [] }];
    const running = pool.database.batch(statements);
    statements.length = 0;
    expect(await running).toHaveLength(1);
    expect(new Set(pool.asked.map(([, sql]) => sql))).toEqual(new Set(['SELECT 1']));
    expect(pool.asked).toHaveLength(4);
  });
});
