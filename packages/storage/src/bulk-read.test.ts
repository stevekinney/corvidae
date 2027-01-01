import { expect, it } from 'bun:test';

import { storageGetMany, type Storage } from './interface.ts';
import { MemoryStorage } from './memory.ts';
import { scopedStorage } from './scoped-storage.ts';
import { bulkReadBlocks, KEYS_PER_BULK_READ, valuesInKeyOrder } from './sql/bulk-read.ts';
import { bytes } from './testing/storage-test-primitives.test-support.ts';

it('reads one key at a time from a store without a bulk read', async () => {
  using storage = new MemoryStorage();
  await storage.put('a', bytes('a'));
  const read: string[] = [];
  const values = await storageGetMany(
    {
      get: (key) => {
        read.push(key);
        return storage.get(key);
      },
    },
    ['a', 'missing', 'a'],
  );
  expect(values).toEqual([bytes('a'), null, bytes('a')]);
  expect(read).toEqual(['a', 'missing', 'a']);
});

it('hands a store its keys as they were when the read began', async () => {
  using storage = new MemoryStorage();
  await storage.put('a', bytes('a'));
  await storage.put('b', bytes('b'));
  const keys = ['a', 'b'];
  const pending = storageGetMany(storage, keys);
  keys[1] = 'changed';
  expect(await pending).toEqual([bytes('a'), bytes('b')]);
});

it('asks the inner store of a scoped view for the scoped keys only', async () => {
  using inner = new MemoryStorage();
  await inner.put('tenant:a', bytes('scoped'));
  await inner.put('a', bytes('outside'));
  const asked: string[][] = [];
  const bulk: Storage = Object.assign(Object.create(inner) as Storage, {
    capabilities: () => inner.capabilities(),
    getMany: async (keys: readonly string[]) => {
      asked.push([...keys]);
      return Promise.all(keys.map(async (key) => inner.get(key)));
    },
  });

  const scoped = scopedStorage(bulk, 'tenant');
  expect(await storageGetMany(scoped, ['a', 'b', 'tenant:a'])).toEqual([
    bytes('scoped'),
    null,
    null,
  ]);
  expect(asked).toEqual([['tenant:a', 'tenant:b', 'tenant:tenant:a']]);
});

it('splits distinct keys into blocks of at most one statement', () => {
  const keys = Array.from({ length: 2 * KEYS_PER_BULK_READ + 1 }, (_, index) => `k${index}`);
  expect(KEYS_PER_BULK_READ).toBeLessThanOrEqual(100);
  expect(bulkReadBlocks([...keys, ...keys]).map((block) => block.length)).toEqual([
    KEYS_PER_BULK_READ,
    KEYS_PER_BULK_READ,
    1,
  ]);
  expect(bulkReadBlocks(keys).flat()).toEqual(keys);
  expect(bulkReadBlocks([])).toEqual([]);
});

it('gives each repeat of a key a value of its own', () => {
  const [first, second] = valuesInKeyOrder(['a', 'a'], new Map([['a', bytes('a')]]));
  first!.fill(0);
  expect(second).toEqual(bytes('a'));
});

it('gives two keys that a database stores as one a value each', () => {
  const found = new Map([['a\ufffd', bytes('a')]]);
  const [first, second] = valuesInKeyOrder(['a\ud800', 'a\ufffd'], found);
  expect(first).toEqual(bytes('a'));
  first!.fill(0);
  expect(second).toEqual(bytes('a'));
});

it('answers unusual keys by their own value', () => {
  const found = new Map([['__proto__', bytes('own')]]);
  expect(valuesInKeyOrder(['constructor', '__proto__'], found)).toEqual([null, bytes('own')]);
});
