/**
 * What becomes of an A2A task when its connection to PostgreSQL drops while the task's next run
 * starts, and of a chat message and a Retry. The sockets close for real. Runs wherever a server can
 * be reached.
 */
import {
  openPostgresTestDatabase,
  requireOpenedPostgresTestDatabase,
} from '@lostgradient/testing/postgres-server';
import { afterAll, afterEach, describe } from 'bun:test';

import { cleanUp } from '../testing/expired-reviews.test-support.ts';
import { describeLostLaunch } from '../testing/lost-launch.test-support.ts';
import {
  describeLostStoreAtTaskStart,
  openLosingPostgres,
} from '../testing/lost-store.test-support.ts';
import { describeLostStoreAtChatStart } from '../testing/lost-store-chat.test-support.ts';
import { describeLostStoreAtRetry } from '../testing/lost-store-retry.test-support.ts';

const database = await openPostgresTestDatabase();
afterAll(async () => {
  await database?.[Symbol.asyncDispose]();
});
afterEach(cleanUp);

let tables = 0;
function open() {
  tables += 1;
  const { url } = requireOpenedPostgresTestDatabase(database);
  return openLosingPostgres(url, `lost_store_${tables}`);
}

describe.skipIf(database === null)('over PostgreSQL', () => {
  describeLostStoreAtTaskStart('PostgreSQL', open);
  describeLostLaunch('PostgreSQL', open);
  describeLostStoreAtChatStart('PostgreSQL', open);
  describeLostStoreAtRetry('PostgreSQL', open);
});
