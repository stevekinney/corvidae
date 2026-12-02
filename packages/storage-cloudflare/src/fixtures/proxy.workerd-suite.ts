import { describe, expect, test } from 'bun:test';
import { env } from 'cloudflare:workers';

import {
  proxyIntoDurableObject,
  runInDurableObject,
  type DurableObjectState,
} from '@lostgradient/workerd-testing/runtime';

import { CloudflareDurableObjectSQLiteStorage, type Sql } from '../index.ts';

type Namespace = {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(input: string): Promise<Response> };
};

const stubOf = (name: string) => {
  const namespace = env['SQL_OBJECT'] as Namespace;
  return namespace.get(namespace.idFromName(name));
};

const createStorage = (_instance: unknown, state: DurableObjectState) =>
  new CloudflareDurableObjectSQLiteStorage({ sql: state.storage.sql as Sql });

describe('CloudflareDurableObjectSQLiteStorage through proxyIntoDurableObject', () => {
  test('puts, gets and scans inside the object', async () => {
    const storage = await proxyIntoDurableObject(stubOf('proxied'), createStorage);
    await storage.put('a:one', new Uint8Array([1]));
    await storage.put('a:two', new Uint8Array([2]));
    await storage.put('b:other', new Uint8Array([3]));
    expect(await storage.get('a:one')).toEqual(new Uint8Array([1]));
    const entries: [string, Uint8Array][] = [];
    for await (const entry of storage.scan('a:')) entries.push(entry);
    expect(entries).toEqual([
      ['a:one', new Uint8Array([1])],
      ['a:two', new Uint8Array([2])],
    ]);
  });

  test('the same storage used outside the object throws', async () => {
    const storage = await runInDurableObject<unknown, CloudflareDurableObjectSQLiteStorage>(
      stubOf('outside'),
      createStorage,
    );
    let failure: unknown;
    try {
      await storage.put('outside', new Uint8Array([1]));
    } catch (thrown) {
      failure = thrown;
    }
    expect((failure as Error | undefined)?.message).toContain('different Durable Object');
  });
});
