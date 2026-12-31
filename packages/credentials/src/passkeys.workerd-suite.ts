/** The passkey cases inside workerd, with the tables and the shared storage both on D1. */
import type { D1Database } from '@cloudflare/workers-types';
import { D1Storage, migrate, type D1Database as StorageDatabase } from '@lostgradient/storage-d1';
import { env } from 'cloudflare:workers';

import { emptied } from './fixtures/passkey-world.test-support.ts';
import { describePasskeyContract } from './fixtures/passkeys.test-support.ts';
import { d1Database } from './sql/d1.ts';

describePasskeyContract('D1', async () => {
  await migrate(env['STORAGE'] as StorageDatabase);
  return emptied({
    database: d1Database(env['DB'] as D1Database),
    storage: new D1Storage(env['STORAGE'] as StorageDatabase),
  });
});
