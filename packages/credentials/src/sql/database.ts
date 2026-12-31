/** What the two adapters, `guard` and `migrate` share. `index.ts` publishes the types and the error. */

/** One SQL statement and the values for its placeholders. */
export type SqlStatement = {
  /** A single statement in the database's own SQL: `?` placeholders on SQLite, `$1` on Postgres. */
  readonly sql: string;
  /** One value for each placeholder, in order. */
  readonly parameters: readonly (string | number | null)[];
};

/** What one statement of a batch did. */
export type SqlStatementResult = {
  /**
   * The rows the statement returned, keyed by column name. Integer columns are numbers in both
   * dialects, a Postgres `bigint` included.
   */
  rows: Record<string, unknown>[];
  /** How many rows the statement inserted, updated or deleted. A statement that only reads has 0. */
  changedRows: number;
};

/** A database that runs a list of statements as one unit. */
export type SqlDatabase = {
  /** Which SQL the database speaks. */
  readonly dialect: 'sqlite' | 'postgres';
  /**
   * Run every statement in order, or none of them, and return one result for each. Throws
   * `BatchRefused` when a `guard` stopped the batch, and the database's own error for any other
   * failure. When the connection is lost while the batch commits, that error can't say whether the
   * batch was applied, and nothing runs it again.
   */
  batch(statements: readonly SqlStatement[]): Promise<SqlStatementResult[]>;
};

/** Thrown when a `guard` in the batch found its condition not true. Nothing in the batch was kept. */
export class BatchRefused extends Error {
  /** Always `BatchRefused`. */
  override readonly name = 'BatchRefused';

  /** `cause` is the error the database gave for the guard. */
  constructor(options?: { cause?: unknown }) {
    super('A guard refused the batch, so none of it was kept.', options);
  }
}

/** The table a refusing guard inserts into. It is always empty. */
export const GUARD_TABLE = 'credentials_guard';
/** The constraint a refusing guard breaks. Both adapters know a refusal by this name. */
export const GUARD_CONSTRAINT = 'credentials_guard_passed';

/** Check and copy the caller's statements, so later changes to them can't reach the database. */
export function copyStatements(statements: readonly SqlStatement[]): SqlStatement[] {
  return Array.from(statements, ({ sql, parameters }) => {
    if (typeof sql !== 'string' || sql.trim() === '')
      throw new TypeError('A SQL statement needs its text in `sql`.');
    if (!Array.isArray(parameters))
      throw new TypeError('A SQL statement needs an array of `parameters`.');
    const values = Array.from(parameters as readonly unknown[], (value) => {
      if (value === null || typeof value === 'string' || Number.isFinite(value))
        return value as string | number | null;
      throw new TypeError('A SQL parameter is a string, a finite number or null.');
    });
    return { sql, parameters: values };
  });
}
