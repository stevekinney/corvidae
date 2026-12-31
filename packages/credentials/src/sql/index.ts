/** Run SQL atomically on Cloudflare D1 or Postgres, through one small database type. */
import {
  BatchRefused,
  copyStatements,
  GUARD_CONSTRAINT,
  GUARD_TABLE,
  type SqlDatabase,
  type SqlStatement,
} from './database.ts';

export {
  BatchRefused,
  type SqlDatabase,
  type SqlStatement,
  type SqlStatementResult,
} from './database.ts';

/** A named step of a schema. Once released, a migration never changes: a new step gets a new `id`. */
export type SqlMigration = {
  /** Unique in the database, starting with its module's name, such as `passkeys-001`. */
  readonly id: string;
  /** What the step runs, in the database's own SQL. */
  readonly statements: readonly SqlStatement[];
};

const MIGRATIONS_TABLE = 'credentials_migrations';

/**
 * Held while `migrate` creates its two tables: on Postgres, `CREATE TABLE IF NOT EXISTS` run twice
 * at once can fail instead of finding the other's table. The number only has to be ours.
 */
const setupLock = statement('SELECT pg_advisory_xact_lock(3694202612310001)');

/**
 * Lets one Postgres migration run at a time. Without it, runs that start together roll each other
 * back until `migrate` throws, even for different ids: in so small a table, Postgres's conflict
 * check can't tell the ids apart. `LOCK TABLE` takes no snapshot, so a run that waited for it reads
 * what the run before it committed.
 */
const migrationsLock = statement(`LOCK TABLE ${MIGRATIONS_TABLE} IN SHARE ROW EXCLUSIVE MODE`);

function statement(sql: string, ...parameters: SqlStatement['parameters']): SqlStatement {
  return { sql, parameters };
}

/**
 * A statement that stops its batch with `BatchRefused` unless `condition` is true. The condition's
 * `sql` is one expression, not a whole statement, and a null result refuses like a false one.
 * `migrate` creates the table it needs.
 */
export function guard(dialect: SqlDatabase['dialect'], condition: SqlStatement): SqlStatement {
  if (dialect !== 'sqlite' && dialect !== 'postgres')
    throw new TypeError('A guard needs the dialect of its database: `sqlite` or `postgres`.');
  // Both dialects run the same text. The line break ends a comment the expression may finish with.
  return copyStatements([condition]).map(({ sql, parameters }) => ({
    sql: `INSERT INTO ${GUARD_TABLE} (passed) SELECT 0 WHERE (${sql}\n) IS NOT TRUE`,
    parameters,
  }))[0]!;
}

function copyMigrations(migrations: readonly SqlMigration[]): SqlMigration[] {
  const ids = new Set<string>();
  return Array.from(migrations, ({ id, statements }) => {
    if (typeof id !== 'string' || id === '') throw new TypeError('A migration needs an `id`.');
    if (ids.has(id)) throw new TypeError(`Two migrations have the id ${id}.`);
    ids.add(id);
    return { id, statements: copyStatements(statements) };
  });
}

async function appliedIds(database: SqlDatabase): Promise<Set<unknown>> {
  const [result] = await database.batch([statement(`SELECT id FROM ${MIGRATIONS_TABLE}`)]);
  return new Set(result?.rows.map((row) => row['id']));
}

/**
 * Apply the migrations that this database hasn't recorded yet, in order, each one atomically with
 * its record. It first creates its own two tables, `credentials_migrations` and
 * `credentials_guard`. It is safe to run on every start and from several processes at once. When a
 * migration fails, the ones before it stay applied and the next run starts at the failed one.
 */
export async function migrate(
  database: SqlDatabase,
  migrations: readonly SqlMigration[],
): Promise<void> {
  const copies = copyMigrations(migrations);
  const { dialect } = database;
  const postgres = dialect === 'postgres';
  const [first, second] = postgres ? ['$1', '$2'] : ['?', '?'];

  await database.batch([
    ...(postgres ? [setupLock] : []),
    statement(
      `CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (id text PRIMARY KEY NOT NULL, applied_at ${postgres ? 'bigint' : 'integer'} NOT NULL)`,
    ),
    statement(
      `CREATE TABLE IF NOT EXISTS ${GUARD_TABLE} (passed integer NOT NULL CONSTRAINT ${GUARD_CONSTRAINT} CHECK (passed = 1))`,
    ),
  ]);

  const applied = await appliedIds(database);
  for (const { id, statements } of copies) {
    if (applied.has(id)) continue;
    try {
      await database.batch([
        ...(postgres ? [migrationsLock] : []),
        guard(
          dialect,
          statement(`NOT EXISTS (SELECT 1 FROM ${MIGRATIONS_TABLE} WHERE id = ${first})`, id),
        ),
        statement(
          `INSERT INTO ${MIGRATIONS_TABLE} (id, applied_at) VALUES (${first}, ${second})`,
          id,
          Date.now(),
        ),
        ...statements,
      ]);
    } catch (error) {
      // Another run may have applied it since the read. A migration's own guard refuses the same
      // way, so only the record can tell them apart.
      if (!(error instanceof BatchRefused)) throw error;
      const recorded = await appliedIds(database);
      if (!recorded.has(id)) throw error;
    }
  }
}
