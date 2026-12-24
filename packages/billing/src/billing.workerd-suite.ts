/** The shared billing tests on D1, inside workerd. `billing.integration.test.ts` runs this. */

import { D1Storage, migrate, type D1Database } from '@lostgradient/storage-d1';
import { beforeAll } from 'bun:test';
import { env } from 'cloudflare:workers';
import { describeBillingContract } from './billing.contract.test-support.ts';

const database = env['DB'] as D1Database;
const storage = new D1Storage(database);

beforeAll(() => migrate(database));

describeBillingContract('d1', async () => storage);
