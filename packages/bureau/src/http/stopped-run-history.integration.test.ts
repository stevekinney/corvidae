/**
 * COR-3705 — which rows a stored thread keeps when a run is stopped, on PostgreSQL, wherever a
 * server can be reached.
 */
import { PostgresStorage } from '@lostgradient/storage-postgres';
import {
  openPostgresTestDatabase,
  requireOpenedPostgresTestDatabase,
} from '@lostgradient/testing/postgres-server';
import { afterAll, describe } from 'bun:test';

import { describeStoppedRunHistory } from './stopped-run-history.test-support.ts';

const database = await openPostgresTestDatabase();
afterAll(async () => {
  await database?.[Symbol.asyncDispose]();
});

let tables = 0;
describe.skipIf(database === null)('with a PostgreSQL server', () => {
  describeStoppedRunHistory('PostgreSQL', () => {
    tables += 1;
    const { url } = requireOpenedPostgresTestDatabase(database);
    const storage = new PostgresStorage({ url, table: `stopped_run_${tables}` });
    return { storage, close: async () => storage[Symbol.asyncDispose]() };
  });
});
