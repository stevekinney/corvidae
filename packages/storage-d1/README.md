# @lostgradient/storage-d1

`D1Storage` is a durable `Storage` adapter over a Cloudflare D1 binding. Run `migrate()` before using it; the migration is idempotent and safe on every Worker start.

```ts
import { D1Storage, migrate, type D1Database } from '@lostgradient/storage-d1';

declare const env: { DB: D1Database };

await migrate(env.DB);
const storage = new D1Storage(env.DB);
```

`migrate()` stays available for an application that creates its tables at run time. It runs every exported migration, so it and a migration pipeline always build the same schema.

## Migrations

A Worker that applies its schema through Wrangler and a release pipeline, instead of from inside the application, needs the SQL as files. The package exports the schema as versioned migrations: `migrations` is a deeply frozen, ordered list of `{ version, name, statements }`, `D1Migration` is its element type, and `migrationSql(migration)` renders one migration as the text of a migration file, each statement terminated by `;` and joined by a newline. Every statement is idempotent (`IF NOT EXISTS`), so a database that `migrate()` already created is already at version 1.

A published migration is never edited. A schema change is a new version, which is a new file, because a pipeline's tracking table records which versions it has applied. The package pins every released version's SQL in a test.

This script writes one Wrangler migration file per version, named `000N_storage_d1_<name>.sql`, and never rewrites a file that already exists:

```ts
import { migrationSql, migrations } from '@lostgradient/storage-d1';

const directory = 'migrations';

for (const migration of migrations) {
  const prefix = String(migration.version).padStart(4, '0');
  const path = `${directory}/${prefix}_storage_d1_${migration.name}.sql`;
  if (await Bun.file(path).exists()) continue;
  await Bun.write(path, `${migrationSql(migration)}\n`);
}
```

## Persisted format

The D1 database owns two persisted tables: `storage_d1_kv(key TEXT PRIMARY KEY, value BLOB NOT NULL) WITHOUT ROWID` stores every key and its raw bytes, while `storage_d1_expectation_guard(value INTEGER NOT NULL CHECK (value = 0))` stays empty and aborts a conditional batch when an expectation fails. These stable table names and columns are the adapter's persisted format; do not repurpose either table for application data.

Every read goes to the D1 primary binding. The adapter never uses a Sessions API bookmark or a read replica, so a completed write is visible to the following read and `readAfterWrite` is `'linearizable'`. Conditional batches place their expectation guard and all mutations in one D1 transaction: a failed expectation returns `false` and changes no touched row. The adapter reports `conditionalBatchDeadline`: pass an absolute deadline in milliseconds since the epoch as the third argument and a batch that starts at or after it sends nothing and returns `false`. D1 has no transaction timer, so a guard statement at the end of the same atomic `batch` compares D1's own clock with the deadline and rolls the whole batch back when it has passed; the Worker's clock only short-circuits a batch that is already late. Pass `{ now }` as the constructor's second argument to inject the Worker clock.
