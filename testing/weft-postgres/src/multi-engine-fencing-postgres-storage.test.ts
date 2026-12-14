import { describe, expect, test } from 'bun:test';

import { PostgresStorage } from '@lostgradient/storage-postgres';
import { FENCING_BACKENDS } from '../../../packages/weft/src/testing/multi-engine-fencing.test-support.ts';
import { openFencingStorage } from './multi-engine-fencing-postgres-storage.ts';

describe('the Postgres fencing storage opener', () => {
  test('builds the adapter the operating contract names for the postgres backend, able to fence', async () => {
    // No query runs, so the pool never connects and no server is needed.
    const storage = await openFencingStorage('postgres://fencing@127.0.0.1:1/unused', 'weft_probe');
    try {
      expect(storage).toBeInstanceOf(PostgresStorage);
      expect(storage.constructor.name).toBe(FENCING_BACKENDS.postgres.adapter);
      expect(storage.capabilities().conditionalBatch).toBe(true);
    } finally {
      await (storage as PostgresStorage)[Symbol.asyncDispose]();
    }
  });
});
