/** The statements a list of API keys takes on D1, inside workerd. */
import {
  D1Storage,
  migrate,
  type D1Database,
  type D1PreparedStatement,
} from '@lostgradient/storage-d1';
import { test } from 'bun:test';
import { env } from 'cloudflare:workers';

import { expectListInBlocks } from './fixtures/api-key-statements.test-support.ts';

test('lists 500 API keys on D1 in blocks of bound parameters', async () => {
  const database = env['DB'] as D1Database;
  await migrate(database);
  const statements: number[] = [];
  const counted: D1Database = {
    batch: (prepared) => database.batch(prepared),
    exec: (query) => database.exec(query),
    prepare(query) {
      const statement = database.prepare(query);
      return {
        first: () => statement.first(),
        all: () => statement.all(),
        bind(...values): D1PreparedStatement {
          statements.push(values.length);
          return statement.bind(...values);
        },
      };
    },
  };
  await expectListInBlocks(new D1Storage(counted), statements);
});
