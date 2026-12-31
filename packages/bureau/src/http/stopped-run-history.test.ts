/** COR-3705 — which rows a stored thread keeps when a run is stopped, on SQLite. */
import { createDefaultRuntimeServices } from '@lostgradient/lifecycle';

import { createSqliteStorageFixture } from '../test/storage-fixtures.ts';
import { describeStoppedRunHistory } from './stopped-run-history.test-support.ts';

describeStoppedRunHistory('SQLite', () => {
  const fixture = createSqliteStorageFixture({ runtime: createDefaultRuntimeServices() });
  return { storage: fixture.storage, close: () => fixture.dispose() };
});
