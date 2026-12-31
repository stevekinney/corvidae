/** The Postgres adapter. It imports no driver: the application passes its own pool. */
import type { SqlDatabase } from './database.ts';
import { transactionalDatabase, type PostgresPool } from './postgres-transactions.ts';

const timing = {
  wait: (milliseconds: number) =>
    new Promise<void>((resolve) => void setTimeout(resolve, milliseconds)),
  random: () => Math.random(),
};

/**
 * The database behind a `pg` pool, or any pool whose `connect` gives the same client, such as the
 * `Pool` of `@neondatabase/serverless`. The pool stays the application's to end.
 *
 * Each batch is one serializable transaction. When Postgres rolls it back for a concurrent one, it
 * is run again after a short random wait, at most three times, so the loser of a race meets its
 * guard. After the last rerun Postgres's own error is thrown, and nothing of the batch was kept.
 */
export function postgresDatabase(pool: PostgresPool): SqlDatabase {
  return transactionalDatabase(pool, timing);
}
