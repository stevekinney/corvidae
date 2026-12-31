/**
 * The conditional cancel on Postgres. The suite is Weft's; the Bun SQLite variant is
 * `packages/weft/src/testing/conditional-cancel.test.ts`. Skipped when no server is reachable (see
 * `@lostgradient/testing/postgres-server`).
 */
import { PostgresStorage } from '@lostgradient/storage-postgres';
import {
  openPostgresTestDatabase,
  requireOpenedPostgresTestDatabase,
} from '@lostgradient/testing/postgres-server';
import { afterAll, describe } from 'bun:test';

import { describeConditionalCancel } from '../../../packages/weft/src/testing/conditional-cancel.test-support.ts';

const database = await openPostgresTestDatabase();
afterAll(async () => {
  await database?.[Symbol.asyncDispose]();
});

let tables = 0;

describe.skipIf(database === null)('over PostgreSQL', () => {
  describeConditionalCancel('PostgreSQL', async () => {
    tables += 1;
    const { url } = requireOpenedPostgresTestDatabase(database);
    const storage = new PostgresStorage({ url, table: `conditional_cancel_${tables}` });
    return { storage, close: async () => await storage[Symbol.asyncDispose]() };
  });
});
