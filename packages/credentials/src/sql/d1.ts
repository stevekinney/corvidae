/** The Cloudflare D1 adapter. It imports no Cloudflare types: the binding is typed by its shape. */
import { BatchRefused, copyStatements, GUARD_CONSTRAINT, type SqlDatabase } from './database.ts';

type PreparedStatement = { bind(...values: unknown[]): PreparedStatement };
type Binding = {
  prepare(sql: string): PreparedStatement;
  batch(
    statements: PreparedStatement[],
  ): Promise<{ results: Record<string, unknown>[]; meta: { changes: number } }[]>;
};

const GUARD_FAILURE = new RegExp(`CHECK constraint failed: ${GUARD_CONSTRAINT}(?!\\w)`);

/** The database behind a D1 binding, such as `env.DB`. D1 runs each batch as one transaction. */
export function d1Database(binding: Binding): SqlDatabase {
  return {
    dialect: 'sqlite',
    async batch(statements) {
      const copies = copyStatements(statements);
      // D1 refuses an empty list.
      if (copies.length === 0) return [];
      try {
        const results = await binding.batch(
          copies.map(({ sql, parameters }) => binding.prepare(sql).bind(...parameters)),
        );
        return results.map(({ results: rows, meta }) => ({ rows, changedRows: meta.changes }));
      } catch (error) {
        // D1 reports a broken constraint only in the message.
        if (error instanceof Error && GUARD_FAILURE.test(error.message))
          throw new BatchRefused({ cause: error });
        throw error;
      }
    },
  };
}
