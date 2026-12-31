/** The conditional cancel on Bun SQLite; `testing/weft-postgres` runs the same cases on Postgres. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';

import { describeConditionalCancel } from './conditional-cancel.test-support.ts';

describeConditionalCancel('SQLite', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'weft-conditional-cancel-'));
  const storage = new BunSQLiteStorage(join(directory, 'weft.db'));
  return {
    storage,
    async close() {
      storage[Symbol.dispose]();
      await rm(directory, { recursive: true, force: true });
    },
  };
});
