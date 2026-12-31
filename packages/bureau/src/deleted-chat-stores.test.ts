/** `testing/deleted-chat-stores.test-support.ts` on SQLite. PostgreSQL has a file of its own. */
import { createDefaultRuntimeServices } from '@lostgradient/lifecycle';

import { createSqliteStorageFixture } from './test/storage-fixtures.ts';
import { describeDeletedChatsOn } from './testing/deleted-chat-stores.test-support.ts';
import { cleanups } from './testing/expired-reviews.test-support.ts';

describeDeletedChatsOn('SQLite', () => {
  const fixture = createSqliteStorageFixture({ runtime: createDefaultRuntimeServices() });
  cleanups.push(() => fixture.dispose());
  return fixture.storage;
});
