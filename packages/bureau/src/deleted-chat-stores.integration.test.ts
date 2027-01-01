/** `testing/deleted-chat-stores.test-support.ts` on PostgreSQL, wherever a server can be reached. */
import { PostgresStorage } from '@lostgradient/storage-postgres';
import {
  openPostgresTestDatabase,
  requireOpenedPostgresTestDatabase,
} from '@lostgradient/testing/postgres-server';
import { afterAll, describe } from 'bun:test';

import { describeDeletedChatsOn } from './testing/deleted-chat-stores.test-support.ts';
import { cleanups } from './testing/expired-reviews.test-support.ts';

const database = await openPostgresTestDatabase();
afterAll(async () => {
  await database?.[Symbol.asyncDispose]();
});

let tables = 0;
describe.skipIf(database === null)('with a PostgreSQL server', () => {
  describeDeletedChatsOn('PostgreSQL', () => {
    tables += 1;
    const { url } = requireOpenedPostgresTestDatabase(database);
    const storage = new PostgresStorage({ url, table: `deleted_chat_${tables}` });
    cleanups.push(() => storage[Symbol.asyncDispose]());
    return storage;
  });
});
