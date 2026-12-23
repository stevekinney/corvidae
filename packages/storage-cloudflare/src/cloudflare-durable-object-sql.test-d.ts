/**
 * Type-level regression test: Cloudflare's published `SqlStorage` type must satisfy the structural
 * {@link Sql} binding this package accepts, with no assertion at the call site.
 *
 * `Sql.exec()` once left its row type unconstrained while Cloudflare's constrains it, so
 * `new CloudflareDurableObjectSQLiteStorage({ sql: ctx.storage.sql })` failed to compile for a
 * consumer that types its Worker with `@cloudflare/workers-types`. The workerd suites cannot catch
 * that, because they assert the binding to `Sql`.
 *
 * The `.test-d.ts` suffix keeps this file, and its import of Cloudflare's types, out of the
 * published declarations. It declares only types, so nothing runs.
 */
import type { SqlStorage } from '@cloudflare/workers-types';

import type { CloudflareDurableObjectSQLiteStorage, Sql } from './index.ts';

/** Fails to compile unless `T` resolves to exactly `true`. */
type Assert<T extends true> = T;

/** `ctx.storage.sql`, as Cloudflare types it, is a `Sql`. */
export type SqlStorageSatisfiesSql = Assert<SqlStorage extends Sql ? true : false>;

/** The adapter's constructor accepts `{ sql: ctx.storage.sql }`. */
export type SqlStorageConstructsTheAdapter = Assert<
  { sql: SqlStorage } extends ConstructorParameters<typeof CloudflareDurableObjectSQLiteStorage>[0]
    ? true
    : false
>;
