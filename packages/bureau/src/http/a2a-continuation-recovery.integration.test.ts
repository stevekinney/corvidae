/**
 * COR-3731 — an approved A2A task goes on after its host stops, over PostgreSQL, wherever a server
 * can be reached.
 */
import { PostgresStorage } from '@lostgradient/storage-postgres';
import {
  openPostgresTestDatabase,
  requireOpenedPostgresTestDatabase,
} from '@lostgradient/testing/postgres-server';
import { afterAll, describe } from 'bun:test';

import { describeContinuationRecovery } from './a2a-continuation-recovery.test-support.ts';

const database = await openPostgresTestDatabase();
afterAll(async () => {
  await database?.[Symbol.asyncDispose]();
});

let tables = 0;
describe.skipIf(database === null)('with a PostgreSQL server', () => {
  describeContinuationRecovery('PostgreSQL', () => {
    tables += 1;
    const { url } = requireOpenedPostgresTestDatabase(database);
    const storage = new PostgresStorage({ url, table: `recovered_${tables}` });
    return { storage, close: async () => storage[Symbol.asyncDispose]() };
  });
});
