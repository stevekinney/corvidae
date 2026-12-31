/** The session suites over `storageSessions` in Bun. The workerd run covers every store. */
import { MemoryStorage } from '@lostgradient/storage';
import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';

import { describeApprovalContract } from './fixtures/approval-contract.test-support.ts';
import {
  describeCookieContract,
  describeSessionContract,
  describeStorageStoreContract,
} from './fixtures/session-contract.test-support.ts';
import { storageUnderTest } from './fixtures/storage-harness.test-support.ts';
import * as api from './sessions.ts';

describeCookieContract(api, ['\u00a0']);
describeStorageStoreContract(api, () => new MemoryStorage());
for (const [name, create] of [
  ['memory storage', () => new MemoryStorage()],
  ['SQLite storage', () => new BunSQLiteStorage(':memory:')],
] as const) {
  const open = async () => storageUnderTest(api, create());
  describeSessionContract(api, name, open);
  describeApprovalContract(api, name, open);
}
