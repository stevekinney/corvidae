/** How the Postgres adapter runs a batch. `postgres.ts` publishes it without the settings. */
import {
  BatchRefused,
  copyStatements,
  GUARD_CONSTRAINT,
  type SqlDatabase,
  type SqlStatement,
  type SqlStatementResult,
} from './database.ts';

type QueryResult = {
  command: string;
  rowCount: number | null;
  rows: Record<string, unknown>[];
  fields: { name: string; dataTypeID: number }[];
};
type Client = {
  query(sql: string, parameters?: unknown[]): Promise<QueryResult>;
  release(destroy?: boolean): void;
  on?(event: 'error', listener: (error: Error) => void): unknown;
  removeListener?(event: 'error', listener: (error: Error) => void): unknown;
};
/** The part of a `pg` pool the adapter uses. */
export type PostgresPool = { connect(): Promise<Client> };

/** How a rerun is held back, so a test can decide instead of the clock and chance. */
export type RerunTiming = {
  wait(milliseconds: number): Promise<void>;
  /** From 0 up to 1, like `Math.random`. */
  random(): number;
};

/**
 * The longest wait before each rerun, in milliseconds. Batches that conflicted once would conflict
 * again if they all started over together, so each waits a random part of this.
 */
const RERUN_WAITS = [25, 50, 100];
/** `serialization_failure` and `deadlock_detected`: Postgres kept nothing, and a rerun can pass. */
const RERUN_CODES = new Set<unknown>(['40001', '40P01']);
const CHECK_VIOLATION = '23514';
/** The type number of `bigint`, which drivers return as text. */
const BIGINT_TYPE = 20;
/** The commands whose row count is of changed rows. For `SELECT` it is of returned ones. */
const CHANGING_COMMANDS = new Set(['INSERT', 'UPDATE', 'DELETE', 'MERGE']);

/** The database `postgresDatabase` returns, with its reruns held back by `timing`. */
export function transactionalDatabase(pool: PostgresPool, timing: RerunTiming): SqlDatabase {
  return {
    dialect: 'postgres',
    async batch(statements) {
      const copies = copyStatements(statements);
      if (copies.length === 0) return [];
      for (let reruns = 0; ; reruns += 1) {
        try {
          return await runTransaction(pool, copies);
        } catch (error) {
          const { code, constraint } = (error ?? {}) as { code?: unknown; constraint?: unknown };
          const longest = RERUN_CODES.has(code) ? RERUN_WAITS[reruns] : undefined;
          if (longest !== undefined) {
            // The client is back in the pool, so waiting holds no connection.
            await timing.wait(timing.random() * longest);
            continue;
          }
          if (code === CHECK_VIOLATION && constraint === GUARD_CONSTRAINT)
            throw new BatchRefused({ cause: error });
          throw error;
        }
      }
    },
  };
}

async function runTransaction(
  pool: PostgresPool,
  statements: readonly SqlStatement[],
): Promise<SqlStatementResult[]> {
  const client = await pool.connect();
  // A pool stops listening for a client's errors while the client is out, and an `error` event
  // nobody hears ends the process. A lost connection also rejects the running query.
  const ignoreError = () => {};
  client.on?.('error', ignoreError);
  let transactionEnded = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    const results: SqlStatementResult[] = [];
    for (const { sql, parameters } of statements)
      results.push(statementResult(await client.query(sql, [...parameters])));
    await client.query('COMMIT');
    transactionEnded = true;
    return results;
  } catch (error) {
    transactionEnded = await client.query('ROLLBACK').then(
      () => true,
      () => false,
    );
    throw error;
  } finally {
    // Without an answer to COMMIT or ROLLBACK the transaction may still be open, so the pool must
    // close that client. It keeps the listener, since its connection may still report errors.
    client.release(!transactionEnded);
    if (transactionEnded) client.removeListener?.('error', ignoreError);
  }
}

/** Runs before COMMIT, so a result that can't be returned leaves nothing behind. */
function statementResult(result: QueryResult): SqlStatementResult {
  // Drivers answer several statements in one text with an array.
  if (Array.isArray(result)) throw new TypeError('Each SQL statement holds exactly one command.');
  const types = new Map(result.fields.map(({ name, dataTypeID }) => [name, dataTypeID]));
  const bigints = [...types].filter(([, type]) => type === BIGINT_TYPE).map(([name]) => name);
  return {
    rows: result.rows.map((row) => ({
      ...row,
      ...Object.fromEntries(bigints.map((name) => [name, bigintAsNumber(name, row[name])])),
    })),
    changedRows: CHANGING_COMMANDS.has(result.command) ? (result.rowCount ?? 0) : 0,
  };
}

function bigintAsNumber(column: string, value: unknown): number | null {
  if (value === null) return null;
  const number = Number(value);
  if (!Number.isSafeInteger(number))
    throw new RangeError(
      `Column ${column} holds a bigint too large for a number. Select it as text.`,
    );
  return number;
}
