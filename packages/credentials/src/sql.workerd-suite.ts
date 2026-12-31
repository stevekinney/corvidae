/** The SQL cases on D1, inside workerd. */
import type { D1Database } from '@cloudflare/workers-types';
import { env } from 'cloudflare:workers';

import { describeSqlContract, dropTables } from './fixtures/sql.test-support.ts';
import { d1Database } from './sql/d1.ts';

describeSqlContract('D1', async () => {
  const database = d1Database(env['DB'] as D1Database);
  await dropTables(database);
  return database;
});
