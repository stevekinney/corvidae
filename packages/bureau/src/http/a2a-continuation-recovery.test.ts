/** COR-3731 — an approved A2A task goes on after its host stops, over SQLite. */
import { createDefaultRuntimeServices } from '@lostgradient/lifecycle';

import { createSqliteStorageFixture } from '../test/storage-fixtures.ts';
import { describeContinuationRecovery } from './a2a-continuation-recovery.test-support.ts';

describeContinuationRecovery('SQLite', () => {
  const fixture = createSqliteStorageFixture({ runtime: createDefaultRuntimeServices() });
  return { storage: fixture.storage, close: async () => fixture.dispose() };
});
