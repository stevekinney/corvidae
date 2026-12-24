/** The shared billing tests on real stores: SQLite and Postgres here, and D1 inside workerd. */

import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';
import { PostgresStorage } from '@lostgradient/storage-postgres';
import { openPostgresTestDatabase } from '@lostgradient/testing/postgres-server';
import { runSuiteInWorkerd } from '@lostgradient/workerd-testing';
import { afterAll } from 'bun:test';
import { describeBillingContract } from './billing.contract.test-support.ts';

const database = await openPostgresTestDatabase();
const sqlite = new BunSQLiteStorage(':memory:');
const table = `billing_${crypto.randomUUID().replaceAll('-', '')}`;
const postgres = database && new PostgresStorage({ url: database.url, table });

afterAll(async () => {
  sqlite[Symbol.dispose]();
  await postgres?.[Symbol.asyncDispose]();
  await database?.[Symbol.asyncDispose]();
});

describeBillingContract('sqlite', async () => sqlite);

describeBillingContract('postgres', async () => {
  if (!postgres) throw new Error('PostgreSQL is required for the billing storage tests');
  return postgres;
});

await runSuiteInWorkerd({
  suite: new URL('./billing.workerd-suite.ts', import.meta.url).pathname,
  d1Databases: ['DB'],
});
