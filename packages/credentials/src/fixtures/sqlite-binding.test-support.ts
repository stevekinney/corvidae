/** Bun's SQLite behind the shape of a D1 binding, for the cases that run without workerd. */
import { Database, type SQLQueryBindings } from 'bun:sqlite';

type Prepared = {
  sql: string;
  values: SQLQueryBindings[];
  bind(...values: unknown[]): Prepared;
};

/** A binding over a new, empty database in memory. */
export function sqliteBinding() {
  const database = new Database(':memory:');
  const prepare = (sql: string, values: SQLQueryBindings[] = []): Prepared => ({
    sql,
    values,
    bind: (...bound) => prepare(sql, bound as SQLQueryBindings[]),
  });
  const run = database.transaction((statements: Prepared[]) =>
    statements.map(({ sql, values }) => {
      const query = database.query<Record<string, unknown>, SQLQueryBindings[]>(sql);
      return /^\s*SELECT|RETURNING/.test(sql)
        ? { results: query.all(...values), meta: { changes: 0 } }
        : { results: [], meta: { changes: query.run(...values).changes } };
    }),
  );
  return { prepare, batch: async (statements: Prepared[]) => run(statements) };
}
