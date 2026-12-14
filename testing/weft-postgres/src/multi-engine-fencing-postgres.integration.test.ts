/**
 * Two Weft hosts cannot take ownership of the same run (COR-3053), on Postgres: every row of the
 * fencing matrix with real Bun processes, each with its own connection to one server and one
 * table per scenario. The suite is Weft's; the Bun SQLite variant is
 * `packages/weft/src/testing/multi-engine-fencing.integration.test.ts`. The tests are skipped when
 * no server is reachable (see `@lostgradient/testing/postgres-server`).
 */

import { openPostgresTestDatabase } from '@lostgradient/testing/postgres-server';
import { defineFencingSuite } from '../../../packages/weft/src/testing/multi-engine-fencing-scenarios.test-support.ts';
import { openFencingStorage } from './multi-engine-fencing-postgres-storage.ts';

// Opened at load, before any hook is timed — see `openPostgresTestDatabase`.
const database = await openPostgresTestDatabase();
try {
  await defineFencingSuite({
    backend: 'postgres',
    location: database === null ? null : () => database.url,
    storageModule: new URL('./multi-engine-fencing-postgres-storage.ts', import.meta.url).href,
    open: openFencingStorage,
  });
} finally {
  await database?.[Symbol.asyncDispose]();
}
