/**
 * COR-3235: a host marks a run not fully known before it relays a change of it that Bureau never
 * sees, and holds the change back when the mark could not be written.
 */
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, test } from 'bun:test';

import { createRunContributorStore } from './run-contributors';

const store = () => createRunContributorStore(textValueStore(new MemoryStorage()), () => {});

describe('marking a run not fully known', () => {
  test('a run with a record, and every run started from it', async () => {
    const records = store();
    await records.begin('parent', ['alice']);
    await records.begin('child', [], 'parent');
    expect(await records.contributorsOf('child')).toEqual({ known: true, people: ['alice'] });

    await records.markUnknown('parent');

    expect(await records.contributorsOf('parent')).toEqual({ known: false });
    expect(await records.contributorsOf('child')).toEqual({ known: false });
  });

  test('a run with no record yet, which its first write does not undo', async () => {
    const records = store();
    await records.markUnknown('later');
    await records.begin('later', ['alice']);
    expect(await records.contributorsOf('later')).toEqual({ known: false });
  });

  test('rejects when storage refuses it, unlike every other write', async () => {
    const storage = textValueStore(new MemoryStorage());
    const records = createRunContributorStore(
      {
        ...storage,
        get: (key) => storage.get(key),
        list: (prefix) => storage.list(prefix),
        set: (key, value) => storage.set(key, value),
        delete: (key) => storage.delete(key),
        conditionalBatch: () => Promise.reject(new Error('storage is down')),
      },
      () => {},
    );
    expect(await rejectionOf(records.markUnknown('run'))).toMatchObject({
      message: 'storage is down',
    });
  });
});
