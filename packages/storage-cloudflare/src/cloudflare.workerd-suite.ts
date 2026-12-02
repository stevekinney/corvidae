import { describe, expect, test } from 'bun:test';
import { env } from 'cloudflare:workers';

import {
  runBasicStorageContract,
  runBinaryAndLargeScanStorageConformance,
  runConcurrentConditionalBatchConformance,
  runStorageCapabilityConformance,
} from '@lostgradient/storage/testing';
import {
  proxyIntoDurableObject,
  runInDurableObject,
  type DurableObjectState,
} from '@lostgradient/workerd-testing/runtime';

import type { Storage } from '@lostgradient/storage';

import { CloudflareDurableObjectSQLiteStorage, type Sql } from './index.ts';

type Namespace = {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(input: string): Promise<Response> };
};

let objectCount = 0;

/** A stub for a Durable Object no other case has touched, so every case starts on an empty table. */
function freshStub() {
  objectCount += 1;
  const namespace = env['SQL_OBJECT'] as Namespace;
  return namespace.get(namespace.idFromName(`storage-${objectCount}`));
}

function createInObject(valueEncoding: 'base64' | 'blob') {
  return (_instance: unknown, state: DurableObjectState) =>
    new CloudflareDurableObjectSQLiteStorage({ sql: state.storage.sql as Sql, valueEncoding });
}

/**
 * Open the adapter inside a fresh object. The proxy makes every method asynchronous, but the
 * contract reads `capabilities()` synchronously, so that one answer is fetched once and served
 * from here; the rest of the surface runs inside the object on each call.
 */
async function createStorage(valueEncoding: 'base64' | 'blob') {
  const remote = await proxyIntoDurableObject(freshStub(), createInObject(valueEncoding));
  const capabilities = await remote.capabilities();
  return new Proxy(remote, {
    get: (target, property) =>
      property === 'capabilities' ? () => capabilities : Reflect.get(target, property),
  }) as unknown as Storage;
}

const expected = {
  persistence: 'local',
  readAfterWrite: 'linearizable',
  scanConsistency: 'snapshot',
  atomicBatch: true,
  conditionalBatch: true,
  boundedRangeDelete: true,
} as const;

for (const valueEncoding of ['base64', 'blob'] as const) {
  const name = `CloudflareDurableObjectSQLiteStorage in a Durable Object (${valueEncoding})`;
  const options = { create: () => createStorage(valueEncoding) };
  runStorageCapabilityConformance(name, { ...options, expected });
  runBasicStorageContract(name, options);
  runBinaryAndLargeScanStorageConformance(name, options);
  runConcurrentConditionalBatchConformance(name, options);
}

describe('CloudflareDurableObjectSQLiteStorage atomicity in a Durable Object', () => {
  test('a scan started during a 50-operation batch sees none or all of its keys', async () => {
    const storage = await proxyIntoDurableObject(freshStub(), createInObject('base64'));
    const operations = Array.from({ length: 50 }, (_, index) => ({
      type: 'put' as const,
      key: `atomic:${String(index).padStart(2, '0')}`,
      value: new Uint8Array([index]),
    }));

    // Each proxy call is its own request to the object. Start the scan without awaiting the batch.
    const batch = storage.batch(operations);
    const scan = storage.scan('atomic:');
    const [, seen] = await Promise.all([batch, scan]);

    expect([0, 50]).toContain((seen as unknown[]).length);
    expect((await storage.scan('atomic:')) as unknown[]).toHaveLength(50);
  });
});

describe('CloudflareDurableObjectSQLiteStorage valueEncoding in a Durable Object', () => {
  test('a cross-encoding mismatch surfaces during scan(), not just get()', async () => {
    const message = await runInDurableObject<unknown, string>(
      freshStub(),
      async (_instance, state) => {
        const sql = state.storage.sql as Sql;
        const blobStorage = new CloudflareDurableObjectSQLiteStorage({
          sql,
          valueEncoding: 'blob',
        });
        await blobStorage.put('scan:mismatch', new TextEncoder().encode('value'));

        const base64Storage = new CloudflareDurableObjectSQLiteStorage({ sql });
        try {
          const entries: unknown[] = [];
          for await (const entry of base64Storage.scan('scan:')) entries.push(entry);
        } catch (thrown) {
          return (thrown as Error).message;
        }
        return 'no error';
      },
    );
    // `toMatch` is not on the runner's supported list, so test the pattern and assert the boolean.
    const mismatchMessage =
      /valueEncoding: 'base64'.*per-table storage-format decision.*different valueEncoding.*same valueEncoding.*different table name/s;
    expect(mismatchMessage.test(message)).toBe(true);
  });
});
