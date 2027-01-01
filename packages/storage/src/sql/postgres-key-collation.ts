import type { PostgresKeyValueQueries } from './postgres-key-value-queries.ts';
import type { PostgresPool } from './postgres-pool.ts';

/**
 * Verify the configured table's `key` column uses the `C` collation. `CREATE
 * TABLE IF NOT EXISTS` is a no-op against a pre-existing table, so a table
 * created elsewhere with the database's default (locale) collation would
 * silently break the lexicographic prefix scans the engine depends on. A table
 * the adapter just created always has `COLLATE "C"`, so this only ever fails
 * for a foreign, mis-collated table — fail loudly with an actionable message
 * rather than corrupt scan results.
 *
 * The introspection is scoped to the configured table reference (passed as
 * `to_regclass($1)`), so a `kv` table elsewhere on the search path cannot be
 * inspected by mistake.
 */
export async function assertPostgresKeyCollation(
  pool: PostgresPool,
  queries: PostgresKeyValueQueries,
): Promise<void> {
  const result = await pool.query(queries.selectKeyCollation, [queries.tableReference]);
  const collation = result.rows[0]?.['collation'];
  if (collation === 'C') return;
  // No row means the table is absent (unexpected — it was just created — but
  // treat an unknowable collation as a hard error rather than assume success).
  // The introspection query always selects a text column, so a non-string value
  // is impossible in practice; describe it generically if it ever occurs.
  const found =
    collation === undefined
      ? 'no such table'
      : typeof collation === 'string'
        ? `"${collation}"`
        : 'an unexpected collation value';
  throw new Error(
    `Postgres storage requires the ${queries.tableReference} table's "key" column to use COLLATE "C" (found ${found}). A table created without COLLATE "C" sorts keys by the database locale, which breaks Weft's lexicographic prefix scans. Use a fresh table, or recreate it as: CREATE TABLE ${queries.tableReference} (key TEXT COLLATE "C" PRIMARY KEY, value BYTEA NOT NULL).`,
  );
}
