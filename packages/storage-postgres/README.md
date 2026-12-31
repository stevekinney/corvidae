# @lostgradient/storage-postgres

The Postgres storage adapter. `PostgresStorage` is a `Storage` over a standard Postgres server, spoken to through the `pg` (node-postgres) driver. It keeps every key in one `kv(key TEXT COLLATE "C", value BYTEA, updated_at BIGINT)` table, records each write's time (from the `now` option, `Date.now` by default) for `stat` and `scanWithMetadata` to read, adds the `updated_at` column to a table created before it existed, commits a batch in one `SERIALIZABLE` transaction (retrying serialization failures), and reports `readAfterWrite: 'linearizable'`, which holds for a primary endpoint. The SQL it runs lives in `@lostgradient/storage/sql`, shared with the Neon adapter; this package supplies the `pg` pool and nothing else. Its dependencies are `@lostgradient/storage` and `pg`.

| Entry                            | What it holds                                   |
| -------------------------------- | ----------------------------------------------- |
| `@lostgradient/storage-postgres` | `PostgresStorage` and `PostgresStorageOptions`. |

## Connect to a server

Pass a connection URL. The `pg` driver loads on first use, and the storage closes the pool it created when it is disposed.

```ts
import { PostgresStorage } from '@lostgradient/storage-postgres';

await using storage = new PostgresStorage({
  url: 'postgresql://user:password@localhost:5432/app',
});
const encoder = new TextEncoder();

await storage.batch([
  { type: 'put', key: 'app:orders:1', value: encoder.encode('open') },
  { type: 'put', key: 'app:orders:2', value: encoder.encode('shipped') },
]);

const keys: string[] = [];
for await (const key of storage.keys('app:orders:')) keys.push(key);
console.log(keys); // ['app:orders:1', 'app:orders:2']
```

## Share a database

Point `schema` and `table` at names of your own to keep the store beside an application's tables.

```ts
import { PostgresStorage } from '@lostgradient/storage-postgres';

await using storage = new PostgresStorage({
  url: 'postgresql://user:password@localhost:5432/app',
  schema: 'weft',
  table: 'kv',
});
await storage.put('app:greeting', new TextEncoder().encode('hello'));
```

## Share a pool

Pass a `pool` (anything shaped like a `pg.Pool`) to reuse an application's connections. The caller owns an injected pool, so disposing the storage leaves it open. Listen for the pool's `error` event yourself: `pg` emits it when the server closes an idle connection, and an unheard one ends the process. The storage does this for a pool it creates.

## When the connection is lost

An operation that has no connection to the server, or loses it, rejects with an error whose `code` is `STORAGE_UNAVAILABLE` and whose `cause` is the driver's error. The adapter doesn't try the operation again, and the next one opens another connection.

| Reported as `STORAGE_UNAVAILABLE` | Keeps the driver's own error |
| --- | --- |
| A connection exception: `08000`, `08001`, `08003`, `08004`, `08006`, `08007` | A mistake in the statement, such as `42P01`, or a constraint, such as `23505` |
| A connection the server ended, or a server that isn't ready: `57P01`, `57P02`, `57P03`, `57P05` | A transaction abort, `40001` or `40P01`, which `conditionalBatch` tries again itself a limited number of times |
| No connection left: `53300` | A wrong database name or sign-in, such as `3D000` or `28P01`, or a transaction past your `transaction_timeout`, `25P04` |
| A socket that failed, such as `ECONNREFUSED`, `ECONNRESET` or `ENOTFOUND`, or that `pg` reports as closed or timed out | A storage used after it was disposed, or an injected pool its owner ended |

A read can be made again. A write may have landed before its answer was lost, so make it safe to repeat: use `conditionalBatch` with the value you expect, and read what is stored before you write it again.

```ts
import { PostgresStorage } from '@lostgradient/storage-postgres';

await using storage = new PostgresStorage({
  url: 'postgresql://user:password@localhost:5432/app',
});

try {
  await storage.get('app:greeting');
} catch (error) {
  const unavailable =
    error instanceof Error && 'code' in error && error.code === 'STORAGE_UNAVAILABLE';
  if (!unavailable) throw error;
  console.log('Try again later:', error.cause);
}
```

## Hand it to Weft or Bureau

Weft and Bureau take a `Storage` you construct. Pass this one to `new Engine({ storage })` from `@lostgradient/weft`, or to Bureau's `storage` option.

## Test it

The package runs the shared contract from `@lostgradient/storage/testing` against `PostgresStorage` over PGlite, and a live suite against a real server through `@lostgradient/testing/postgres-server`. The live suite uses the server that `WEFT_TEST_POSTGRES_URL` names, or starts a disposable cluster when `initdb` and `pg_ctl` are on `PATH`, and skips only when neither exists. `bun run test:coverage` fails below full line and function coverage of its own files. `bun run test:benchmarks` measures how the deployment binding stamp behaves under Postgres `SERIALIZABLE` and needs the same server.

## Cloudflare Workers

Bind the primary PostgreSQL endpoint through Hyperdrive and pass its Worker-provided connection string to `PostgresStorage`:

```ts
import { PostgresStorage } from '@lostgradient/storage-postgres';

declare const env: { HYPERDRIVE: { connectionString: string } };
await using storage = new PostgresStorage({ url: env.HYPERDRIVE.connectionString });
```

The Worker needs the `nodejs_compat` compatibility flag for `pg`. Hyperdrive provides the Worker-safe connection string; the Worker should not read a direct database URL from its environment.
