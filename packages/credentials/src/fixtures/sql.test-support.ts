/** The cases every SQL adapter passes: in workerd on D1, and under Bun on a Postgres server. */
import { describe, expect, test } from 'bun:test';

import {
  BatchRefused,
  guard,
  migrate,
  type SqlDatabase,
  type SqlMigration,
  type SqlStatement,
} from '../sql/index.ts';

/** Past 2038, where a time in seconds outgrows 32 bits, and in milliseconds far past them. */
const PAST_2038 = Date.UTC(2100, 0, 1, 0, 0, 0, 123);
const TABLES = ['credentials_migrations', 'credentials_guard', 'codes', 'notes', 'checked'];

/** A statement written with `?`, in the placeholders of `database`. */
export function statement(
  database: SqlDatabase,
  sql: string,
  ...parameters: SqlStatement['parameters']
): SqlStatement {
  let index = 0;
  return {
    sql: database.dialect === 'sqlite' ? sql : sql.replaceAll('?', () => `$${(index += 1)}`),
    parameters,
  };
}

/** The value a promise rejects with. */
export async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected a rejection.');
}

/** Delete every table the cases make, in either dialect. */
export const dropTables = (database: SqlDatabase) =>
  database.batch(TABLES.map((name) => statement(database, `DROP TABLE IF EXISTS ${name}`)));

/** The tables the cases use: codes to spend once, notes with a unique body, and a CHECK of our own. */
export const migrations = (database: SqlDatabase): SqlMigration[] => {
  const time = database.dialect === 'sqlite' ? 'integer' : 'bigint';
  return [
    {
      id: 'codes-001',
      statements: [
        statement(database, `CREATE TABLE codes (code text PRIMARY KEY, used_at ${time})`),
        statement(database, 'CREATE INDEX codes_used ON codes (used_at)'),
      ],
    },
    {
      id: 'codes-002',
      statements: [
        statement(database, 'CREATE TABLE notes (body text PRIMARY KEY)'),
        // Its constraint's name starts with the name of the guard's.
        statement(
          database,
          'CREATE TABLE checked (value integer CONSTRAINT credentials_guard_passed_too CHECK (value = 0))',
        ),
      ],
    },
  ];
};

/** Refuses unless `code` exists and is unused, then marks it used and leaves a note. */
export const spend = (database: SqlDatabase, code: string, note: string): SqlStatement[] => [
  guard(
    database.dialect,
    statement(database, 'EXISTS (SELECT 1 FROM codes WHERE code = ? AND used_at IS NULL)', code),
  ),
  statement(database, 'UPDATE codes SET used_at = ? WHERE code = ?', PAST_2038, code),
  statement(database, 'INSERT INTO notes (body) VALUES (?)', note),
];

export async function rowsOf(database: SqlDatabase, sql: string) {
  const [result] = await database.batch([statement(database, sql)]);
  return result!.rows;
}

/**
 * `database`, where each caller's batch that `matches` waits after it ran until `count` of them
 * have. It lines up runs that must overlap without a sleep.
 */
function meetingAfter(
  database: SqlDatabase,
  count: number,
  matches: (statements: readonly SqlStatement[]) => boolean,
): SqlDatabase {
  const { promise, resolve } = Promise.withResolvers<void>();
  let arrived = 0;
  return {
    dialect: database.dialect,
    async batch(statements) {
      const waits = matches(statements);
      const results = await database.batch(statements);
      if (waits) {
        arrived += 1;
        if (arrived === count) resolve();
        await promise;
      }
      return results;
    },
  };
}

/** `open` returns a database with none of the tables above. */
export function describeSqlContract(name: string, open: () => Promise<SqlDatabase>): void {
  const ready = async () => {
    const database = await open();
    await migrate(database, migrations(database));
    return database;
  };

  describe(`a batch on ${name}`, () => {
    test('AC2: keeps nothing when its last statement fails, and the error reaches the caller', async () => {
      const database = await ready();
      const insert = statement(database, 'INSERT INTO notes (body) VALUES (?)', 'twice');
      const failure = await failureOf(
        database.batch([
          statement(database, 'INSERT INTO codes (code) VALUES (?)', 'first'),
          insert,
          insert,
        ]),
      );
      expect(failure).toBeInstanceOf(Error);
      expect(failure).not.toBeInstanceOf(BatchRefused);
      expect((failure as Error).message).toMatch(/unique constraint/i);
      expect(await rowsOf(database, 'SELECT code FROM codes')).toEqual([]);
      expect(await rowsOf(database, 'SELECT body FROM notes')).toEqual([]);
    });

    test('AC2: returns the rows and the count of changed rows of each statement', async () => {
      const database = await ready();
      expect(
        await database.batch([
          statement(database, 'INSERT INTO notes (body) VALUES (?), (?)', 'a', 'b'),
          statement(database, 'SELECT body FROM notes ORDER BY body'),
          statement(database, 'UPDATE notes SET body = ? WHERE body = ? RETURNING body', 'c', 'a'),
          statement(database, 'UPDATE notes SET body = ? WHERE body = ?', 'd', 'missing'),
          statement(database, 'DELETE FROM notes'),
        ]),
      ).toEqual([
        { rows: [], changedRows: 2 },
        { rows: [{ body: 'a' }, { body: 'b' }], changedRows: 0 },
        { rows: [{ body: 'c' }], changedRows: 1 },
        { rows: [], changedRows: 0 },
        { rows: [], changedRows: 2 },
      ]);
    });

    test('with no statements returns no results', async () => {
      const database = await open();
      expect(await database.batch([])).toEqual([]);
    });

    test('runs the statements as they were when it was called', async () => {
      const database = await ready();
      const parameters = ['called'];
      const insert = { ...statement(database, 'INSERT INTO notes (body) VALUES (?)'), parameters };
      const statements = [insert];
      const running = database.batch(statements);
      parameters[0] = 'changed';
      insert.sql = 'nonsense';
      statements.length = 0;
      await running;
      expect(await rowsOf(database, 'SELECT body FROM notes')).toEqual([{ body: 'called' }]);
    });

    test('AC3: reads a time past 2038 back as the same number', async () => {
      const database = await ready();
      const [, read] = await database.batch([
        statement(database, 'INSERT INTO codes (code, used_at) VALUES (?, ?)', 'late', PAST_2038),
        statement(database, 'SELECT used_at FROM codes WHERE used_at = ?', PAST_2038),
      ]);
      expect(read!.rows).toEqual([{ used_at: PAST_2038 }]);
      await database.batch([statement(database, 'UPDATE codes SET used_at = NULL')]);
      expect(await rowsOf(database, 'SELECT used_at FROM codes')).toEqual([{ used_at: null }]);
    });
  });

  describe(`a guard on ${name}`, () => {
    test('AC6: refuses with BatchRefused when its condition is false or null', async () => {
      const database = await ready();
      for (const condition of ['1 = 2', '(SELECT 1 FROM codes) = 1', '1 = 1 AND NULL -- why']) {
        const failure = await failureOf(
          database.batch([
            statement(database, 'INSERT INTO notes (body) VALUES (?)', 'before'),
            guard(database.dialect, statement(database, condition)),
          ]),
        );
        expect(failure).toBeInstanceOf(BatchRefused);
        expect((failure as BatchRefused).name).toBe('BatchRefused');
        expect((failure as BatchRefused).cause).toBeInstanceOf(Error);
      }
      expect(await rowsOf(database, 'SELECT body FROM notes')).toEqual([]);
    });

    test('AC6: lets the batch through when its condition is true, and leaves its table empty', async () => {
      const database = await ready();
      await database.batch([statement(database, 'INSERT INTO codes (code) VALUES (?)', 'one')]);
      await database.batch(spend(database, 'one', 'kept'));
      expect(await rowsOf(database, 'SELECT body FROM notes')).toEqual([{ body: 'kept' }]);
      expect(await rowsOf(database, 'SELECT passed FROM credentials_guard')).toEqual([]);
    });

    test("AC6: another table's broken check is the database's own error", async () => {
      const database = await ready();
      const failure = await failureOf(
        database.batch([statement(database, 'INSERT INTO checked (value) VALUES (1)')]),
      );
      expect(failure).not.toBeInstanceOf(BatchRefused);
      expect((failure as Error).message).toMatch(/check constraint/i);
    });

    test('AC6: two batches spending one code at once give one success and one BatchRefused', async () => {
      const database = await ready();
      await database.batch([statement(database, 'INSERT INTO codes (code) VALUES (?)', 'one')]);
      const outcomes = await Promise.allSettled([
        database.batch(spend(database, 'one', 'left')),
        database.batch(spend(database, 'one', 'right')),
      ]);
      expect(outcomes.map(({ status }) => status).toSorted()).toEqual(['fulfilled', 'rejected']);
      const refused = outcomes.find((outcome) => outcome.status === 'rejected')!;
      expect(refused.reason).toBeInstanceOf(BatchRefused);
      expect(await rowsOf(database, 'SELECT body FROM notes')).toHaveLength(1);
    });
  });

  describe(`migrate on ${name}`, () => {
    const recorded = (database: SqlDatabase) =>
      rowsOf(database, 'SELECT id, applied_at FROM credentials_migrations ORDER BY id');
    const recordedIds = async (database: SqlDatabase) => {
      const rows = await recorded(database);
      return rows.map(({ id }) => id);
    };

    test('AC5: creates its two tables, applies in order and records each id', async () => {
      const database = await open();
      await migrate(database, []);
      expect(await recorded(database)).toEqual([]);
      expect(await rowsOf(database, 'SELECT passed FROM credentials_guard')).toEqual([]);

      const [table] = migrations(database);
      const before = Date.now();
      await migrate(database, [
        table!,
        // Fails unless the table came first.
        {
          id: 'a-later-step',
          statements: [statement(database, 'INSERT INTO codes (code) VALUES (?)', 'seed')],
        },
      ]);
      const rows = await recorded(database);
      expect(rows.map(({ id }) => id)).toEqual(['a-later-step', 'codes-001']);
      for (const { applied_at } of rows) {
        expect(Number.isInteger(applied_at)).toBe(true);
        expect(applied_at).toBeGreaterThanOrEqual(before);
      }
    });

    test('AC5: changes nothing when it runs again', async () => {
      const database = await ready();
      const first = await recorded(database);
      await database.batch([statement(database, 'INSERT INTO codes (code) VALUES (?)', 'kept')]);
      await migrate(database, migrations(database));
      expect(await recorded(database)).toEqual(first);
      expect(await rowsOf(database, 'SELECT code FROM codes')).toEqual([{ code: 'kept' }]);
    });

    test('AC5: runs at once apply each migration once', async () => {
      const count = 4;
      const database = await open();
      // Every run reads an empty record before any of them applies the first migration.
      const together = meetingAfter(database, count, ([only]) =>
        only!.sql.startsWith('SELECT id FROM credentials_migrations'),
      );
      const steps = [
        ...migrations(database),
        {
          id: 'codes-003',
          statements: [statement(database, 'INSERT INTO codes (code) VALUES (?)', 'seed')],
        },
      ];
      await Promise.all(Array.from({ length: count }, () => migrate(together, steps)));
      expect(await recordedIds(database)).toEqual(steps.map(({ id }) => id));
      expect(await rowsOf(database, 'SELECT code FROM codes')).toEqual([{ code: 'seed' }]);
    });

    test('applies the migrations as they were when it was called', async () => {
      const database = await open();
      const [first, second] = migrations(database) as [SqlMigration, SqlMigration];
      const changing = { id: second.id, statements: [...second.statements] };
      const given = [first, changing];
      const running = migrate(database, given);
      changing.id = 'changed';
      changing.statements.length = 0;
      given.length = 0;
      await running;
      expect(await recordedIds(database)).toEqual(['codes-001', 'codes-002']);
      expect(await rowsOf(database, 'SELECT body FROM notes')).toEqual([]);
    });

    test("AC5: applies a second module's migration beside the first's", async () => {
      const database = await ready();
      await migrate(database, [
        {
          id: 'accounts-001',
          statements: [statement(database, 'INSERT INTO notes (body) VALUES (?)', 'accounts')],
        },
      ]);
      expect(await recordedIds(database)).toEqual(['accounts-001', 'codes-001', 'codes-002']);
      expect(await rowsOf(database, 'SELECT body FROM notes')).toEqual([{ body: 'accounts' }]);
    });

    test('keeps nothing of a migration that fails halfway, and starts there next time', async () => {
      const database = await open();
      const [first, second] = migrations(database) as [SqlMigration, SqlMigration];
      const broken = {
        ...second,
        statements: [...second.statements, statement(database, 'INSERT INTO missing VALUES (1)')],
      };
      const failure = await failureOf(migrate(database, [first, broken]));
      expect((failure as Error).message).toContain('missing');
      expect(await recordedIds(database)).toEqual(['codes-001']);
      await migrate(database, [first, second]);
      expect(await recordedIds(database)).toEqual(['codes-001', 'codes-002']);
    });

    test("throws when a migration's own guard refuses it", async () => {
      const database = await open();
      const refused = {
        id: 'refused-001',
        statements: [guard(database.dialect, statement(database, '1 = 2'))],
      };
      expect(await failureOf(migrate(database, [refused]))).toBeInstanceOf(BatchRefused);
      expect(await recorded(database)).toEqual([]);
    });
  });
}
