import { expect, test } from 'bun:test';

import { D1Storage, type D1Database, type D1PreparedStatement } from './index.ts';

/** A binding that answers every bound key with its own text, last key first, as D1 may reorder rows. */
function echoingDatabase(statements: number[]): D1Database {
  const statement = (values: unknown[]): D1PreparedStatement => ({
    bind: (...bound) => {
      statements.push(bound.length);
      return statement(bound);
    },
    first: async () => null,
    all: async <Row>() => ({
      results: values
        .toReversed()
        .map((key) => ({ key, value: new TextEncoder().encode(String(key)).buffer })) as Row[],
    }),
  });
  return { prepare: () => statement([]), batch: async () => [], exec: async () => undefined };
}

test('reads many keys in statements of at most 100 bound parameters', async () => {
  const statements: number[] = [];
  const storage = new D1Storage(echoingDatabase(statements));
  const keys = Array.from({ length: 250 }, (_, index) => `key:${index}`);

  const values = await storage.getMany([...keys, ...keys]);

  expect(values.map((value) => new TextDecoder().decode(value!))).toEqual([...keys, ...keys]);
  expect(statements).toEqual([100, 100, 50]);
});

test('sends nothing for no keys', async () => {
  const statements: number[] = [];
  expect(await new D1Storage(echoingDatabase(statements)).getMany([])).toEqual([]);
  expect(statements).toEqual([]);
});
