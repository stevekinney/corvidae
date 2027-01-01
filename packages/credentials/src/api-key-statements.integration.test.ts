/** The statements a list of API keys takes on D1 in workerd and on a live Postgres server. */
import { PostgresStorage } from '@lostgradient/storage-postgres';
import { createPostgresTestServer, trackPostgresPool } from '@lostgradient/testing/postgres-server';
import { runSuiteInWorkerd } from '@lostgradient/workerd-testing';
import { afterAll, expect, test } from 'bun:test';
import { Pool } from 'pg';

import { expectListInBlocks } from './fixtures/api-key-statements.test-support.ts';

await runSuiteInWorkerd({
  suite: new URL('./api-keys.workerd-suite.ts', import.meta.url).pathname,
  d1Databases: ['DB'],
});

const server = await createPostgresTestServer();
const tracked = trackPostgresPool(new Pool({ connectionString: server.url }));
// A schema of its own, since a supplied server may hold someone else's tables.
const schema = `credentials_api_keys_${crypto.randomUUID().replaceAll('-', '')}`;
afterAll(async () => {
  await tracked.pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await tracked.end();
  await server[Symbol.asyncDispose]();
});

test('lists 500 API keys on Postgres in blocks', async () => {
  const statements: number[] = [];
  const pool = tracked.pool;
  await using storage = new PostgresStorage({
    schema,
    pool: {
      query: (sql, parameters) => {
        statements.push(parameters?.length ?? 0);
        return pool.query(sql, parameters);
      },
      connect: () => pool.connect(),
      end: async () => {},
    },
  });
  expect(await storage.count('')).toBe(0);
  await expectListInBlocks(storage, statements);
});
