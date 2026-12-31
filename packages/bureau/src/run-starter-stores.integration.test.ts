/** `testing/run-starter-stores.test-support.ts` on PostgreSQL, wherever a server can be reached. */
import { PostgresStorage } from '@lostgradient/storage-postgres';
import {
  openPostgresTestDatabase,
  requireOpenedPostgresTestDatabase,
} from '@lostgradient/testing/postgres-server';
import { afterAll, describe } from 'bun:test';

import { cleanups } from './testing/expired-reviews.test-support.ts';
import { describeRunStarterOn } from './testing/run-starter-stores.test-support.ts';

const database = await openPostgresTestDatabase();
afterAll(async () => {
  await database?.[Symbol.asyncDispose]();
});

let tables = 0;
describe.skipIf(database === null)('with a PostgreSQL server', () => {
  describeRunStarterOn('PostgreSQL', () => {
    tables += 1;
    const table = `run_starter_${tables}`;
    return () => {
      const { url } = requireOpenedPostgresTestDatabase(database);
      const storage = new PostgresStorage({ url, table });
      cleanups.push(() => storage[Symbol.asyncDispose]());
      return storage;
    };
  });
});
