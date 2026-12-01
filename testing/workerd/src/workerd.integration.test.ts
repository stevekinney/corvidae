import { expect, spyOn, test } from 'bun:test';
import { Miniflare } from 'miniflare';

import { withWorker } from './workerd.ts';

const entry = new URL('./fixture-worker.ts', import.meta.url).pathname;
const assets = new URL('./fixtures', import.meta.url).pathname;

async function responseText(response: Promise<{ text(): Promise<string> }>): Promise<string> {
  const resolved = await response;
  return resolved.text();
}

test('runs a bundled Worker with platform bindings', async () => {
  const outboundService = (request: Request) =>
    new Response(`stubbed ${new URL(request.url).pathname}`);
  await withWorker(
    {
      entry,
      assets,
      durableObjects: { COUNTER: 'Counter' },
      d1Databases: ['DB'],
      r2Buckets: ['BUCKET'],
      hyperdrives: { HYPERDRIVE: 'postgresql://user:password@localhost:5432/database' },
      outboundService,
    },
    async ({
      dispatchFetch,
      getD1Database,
      getDurableObjectNamespace,
      getR2Bucket,
      outboundService: boundService,
    }) => {
      expect(await responseText(dispatchFetch('https://fixture.test/'))).toBe('round trip');
      expect(await responseText(dispatchFetch('https://fixture.test/durable'))).toBe('1');
      expect(await responseText(dispatchFetch('https://fixture.test/durable'))).toBe('2');
      expect(await responseText(dispatchFetch('https://fixture.test/d1'))).toBe('stored');
      expect(await responseText(dispatchFetch('https://fixture.test/r2'))).toBe('stored');
      expect(await responseText(dispatchFetch('https://fixture.test/async-local-storage'))).toBe(
        'carried',
      );
      expect(await responseText(dispatchFetch('https://fixture.test/outbound'))).toBe(
        'stubbed /fixture',
      );
      expect(await responseText(dispatchFetch('https://fixture.test/hyperdrive'))).toStartWith(
        'postgresql://',
      );
      expect(await responseText(dispatchFetch('https://fixture.test/asset'))).toBe(
        'asset response\n',
      );
      expect(await getD1Database('DB')).toBeDefined();
      expect(await getDurableObjectNamespace('COUNTER')).toBeDefined();
      expect(await getR2Bucket('BUCKET')).toBeDefined();
      expect(boundService).toBe(outboundService);
    },
  );
});

test('disposes Miniflare when the callback throws', async () => {
  const failure = new Error('callback failure');
  const dispose = spyOn(Miniflare.prototype, 'dispose');
  const outcome = await withWorker({ entry }, async () => {
    throw failure;
  }).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(outcome).toBe(failure);
  expect(dispose).toHaveBeenCalledTimes(1);
  dispose.mockRestore();
});

test('binds plain-text variables into the Worker environment', async () => {
  await withWorker(
    { entry, bindings: { PUBLIC_ORIGIN: 'https://example.test' } },
    async ({ dispatchFetch }) => {
      expect(await responseText(dispatchFetch('https://fixture.test/variable'))).toBe(
        'https://example.test',
      );
    },
  );
});

test('leaves the variable unbound when no bindings are given', async () => {
  await withWorker({ entry }, async ({ dispatchFetch }) => {
    expect(await responseText(dispatchFetch('https://fixture.test/variable'))).toBe('unbound');
  });
});

const runtimeModulesEntry = new URL('./fixtures/runtime-modules-worker.ts', import.meta.url)
  .pathname;

test('runs SQL in a Durable Object declared with useSQLite', async () => {
  await withWorker(
    {
      entry: runtimeModulesEntry,
      durableObjects: { SQL_OBJECT: { className: 'SqlObject', useSQLite: true } },
    },
    async ({ dispatchFetch }) => {
      expect(await responseText(dispatchFetch('https://fixture.test/sql'))).toBe('1');
    },
  );
});

test('bundles a Worker that imports cloudflare:workers and calls an RPC method', async () => {
  await withWorker(
    {
      entry: runtimeModulesEntry,
      durableObjects: { RPC_OBJECT: 'Calculator' },
    },
    async ({ dispatchFetch }) => {
      expect(await responseText(dispatchFetch('https://fixture.test/rpc'))).toBe('5');
    },
  );
});
