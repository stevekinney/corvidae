/** The key/value table that holds every key and its raw bytes. */
export const KEY_VALUE_TABLE = 'storage_d1_kv';

/** The always-empty table whose CHECK constraint aborts a conditional batch when an expectation fails. */
export const EXPECTATION_GUARD_TABLE = 'storage_d1_expectation_guard';

/** One versioned step of the D1 schema: a number, a kebab-case name and single-line SQL statements. */
export type D1Migration = {
  /** Monotonically increasing schema version. */
  readonly version: number;
  /** Kebab-case migration name. */
  readonly name: string;
  /** SQL statements applied in order. */
  readonly statements: readonly string[];
};

/**
 * The D1 schema as an ordered, append-only list of immutable versions. A published version is
 * never edited: a schema change is a new version. Every statement is idempotent, so a database
 * that `migrate()` already created is already at version 1.
 */
export const migrations: readonly D1Migration[] = Object.freeze([
  Object.freeze({
    version: 1,
    name: 'create-tables',
    statements: Object.freeze([
      `CREATE TABLE IF NOT EXISTS ${KEY_VALUE_TABLE} (key TEXT PRIMARY KEY, value BLOB NOT NULL) WITHOUT ROWID`,
      `CREATE TABLE IF NOT EXISTS ${EXPECTATION_GUARD_TABLE} (value INTEGER NOT NULL CHECK (value = 0))`,
    ]),
  }),
]);

/**
 * Render one migration as the text of a migration file: every statement terminated by `;` and
 * joined by a newline.
 */
export function migrationSql(migration: D1Migration): string {
  return migration.statements.map((statement) => `${statement};`).join('\n');
}
