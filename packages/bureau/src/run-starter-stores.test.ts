/** `testing/run-starter-stores.test-support.ts` on SQLite. PostgreSQL has a file of its own. */
import { createDefaultRuntimeServices } from '@lostgradient/lifecycle';

import { createSqliteStorageFixture } from './test/storage-fixtures.ts';
import { cleanups } from './testing/expired-reviews.test-support.ts';
import { describeRunStarterOn } from './testing/run-starter-stores.test-support.ts';

describeRunStarterOn('SQLite', () => {
  const fixture = createSqliteStorageFixture({ runtime: createDefaultRuntimeServices() });
  cleanups.push(() => fixture.dispose());
  return () => fixture.open();
});
