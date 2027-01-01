/**
 * The bulk-read cases of the basic storage contract. They run through `storageGetMany`, so an
 * adapter with no `getMany` answers them by single reads and one that has it answers them itself.
 */

import { describe, expect, it } from 'bun:test';

import { type Storage, storageGetMany } from '../interface.ts';
import { bytes, decodeText } from './storage-test-primitives.test-support.ts';

/** Register the bulk-read cases for the adapter that `create` constructs empty for each. */
export function describeBulkRead(name: string, create: () => Storage | Promise<Storage>): void {
  describe(`${name} bulk read`, () => {
    it('answers each key in the order asked, null when missing, repeats each time', async () => {
      using storage = await create();
      await storage.put('many:a', bytes('a'));
      await storage.put('many:b', bytes('b'));
      await storage.put('many:%', bytes('percent'));
      await storage.put('many:empty', new Uint8Array());

      const asked = ['many:b', 'many:missing', 'many:a', 'many:b', 'many:%', 'many:empty', 'many:'];
      expect(await storageGetMany(storage, asked)).toEqual([
        bytes('b'),
        null,
        bytes('a'),
        bytes('b'),
        bytes('percent'),
        new Uint8Array(),
        null,
      ]);
    });

    it('returns no values for no keys', async () => {
      using storage = await create();
      await storage.put('many:a', bytes('a'));
      expect(await storageGetMany(storage, [])).toEqual([]);
      if (storage.getMany) expect(await storage.getMany([])).toEqual([]);
    });

    it('answers a key with a lone surrogate as a single read does', async () => {
      using storage = await create();
      const key = 'many:\ud800';
      await storage.put(key, bytes('surrogate'));
      // Stores differ on which of these are one key, so each is compared with its single read.
      const asked = [key, 'many:\udbff', 'many:\ufffd', 'many:\ufffd\ufffd\ufffd', key];
      const single: (Uint8Array | null)[] = [];
      for (const each of asked) single.push(await storage.get(each));
      expect(single[0]).toEqual(bytes('surrogate'));
      expect(await storageGetMany(storage, asked)).toEqual(single);
    });

    it('answers more keys than one statement takes', async () => {
      using storage = await create();
      const keys = Array.from({ length: 205 }, (_, index) => `many:${index}`);
      await storage.batch(
        keys
          .filter((_, index) => index % 7 !== 0)
          .map((key) => ({ type: 'put' as const, key, value: bytes(key) })),
      );

      const asked = [...keys, ...keys].toReversed();
      const values = await storageGetMany(storage, asked);
      expect(values.map((value) => (value === null ? null : decodeText(value)))).toEqual(
        asked.map((key) => (Number(key.slice('many:'.length)) % 7 === 0 ? null : key)),
      );
    });
  });
}
