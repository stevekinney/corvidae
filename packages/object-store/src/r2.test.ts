import { describe, expect, test } from 'bun:test';

import { ObjectStoreError } from './operations.ts';
import { createR2ObjectOperations, type R2Bucket } from './r2.ts';

function bucketWith(stored: Set<string>, failure?: Error): R2Bucket {
  return {
    delete: async (keys: string | string[]) => {
      if (failure !== undefined) throw failure;
      for (const key of typeof keys === 'string' ? [keys] : keys) stored.delete(key);
    },
  } as unknown as R2Bucket;
}

describe('R2 unconditional delete', () => {
  test('removes a present key and succeeds for an absent one', async () => {
    const stored = new Set(['present', 'other']);
    const operations = createR2ObjectOperations(bucketWith(stored));
    expect(await operations.deleteUnconditionally('present')).toBeUndefined();
    expect([...stored]).toEqual(['other']);
    expect(await operations.deleteUnconditionally('absent')).toBeUndefined();
    expect([...stored]).toEqual(['other']);
  });

  test('raises a redacted ObjectStoreError when the binding fails', async () => {
    const failure = Object.assign(new Error('internal secret detail'), { code: 'R2Failure' });
    const operations = createR2ObjectOperations(bucketWith(new Set(), failure));
    const error = await operations.deleteUnconditionally('a/key').then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(ObjectStoreError);
    expect((error as ObjectStoreError).code).toBe('R2Failure');
    expect(String(error)).toContain('DELETE a/key');
    expect(String(error)).not.toContain('secret');
  });
});
