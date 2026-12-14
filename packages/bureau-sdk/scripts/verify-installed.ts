import { $ } from 'bun';
import { join, resolve } from 'node:path';

/** Exercise the shipped transport, command replies, and types from a clean consumer. */
export async function verifyInstalledBureauSdk(consumer: string): Promise<void> {
  const runtime = join(consumer, 'verify-bureau-sdk.mjs');
  await Bun.write(
    runtime,
    `
      import assert from 'node:assert/strict';
      import { CatalogClientError, createBureauClientWithTransport } from '@lostgradient/bureau-sdk';
      import { createBureauClientWithFetch } from '@lostgradient/bureau-sdk/fetch';
      import { createReviewsClientWithTransport } from '@lostgradient/bureau-sdk/reviews';
      import { CatalogClientError as TransportError } from '@lostgradient/backchannel/client';

      assert.equal(CatalogClientError, TransportError);
      const baseUrl = 'https://host.example/bureau';
      const operation = 'bureau.contexts.input';
      const request = { contextId: 'saved-session', input: { id: 'input-1', payload: 'Continue' } };
      const receipt = {
        admissionSequence: 1, admittedAt: '2026-01-01T00:00:00Z', deliveryMode: 'steer',
        id: 'input-1', revision: 1, sessionId: 'saved-session', state: 'queued',
      };
      const admitted = { outcome: 'admitted', receipt };
      const direct = createBureauClientWithTransport(async (method, params) => {
        assert.equal(method, operation);
        assert.deepEqual(params, request);
        return admitted;
      }, { baseUrl });
      assert.deepEqual(await direct[operation](request), admitted);

      const calls = [];
      const client = createBureauClientWithFetch({
        baseUrl,
        headers: { 'x-api-key': 'fixture-key' },
        async fetch(url, init) {
          const httpRequest = new Request(url, init);
          assert.equal(httpRequest.url, baseUrl + '/jsonrpc');
          assert.equal(httpRequest.method, 'POST');
          assert.equal(httpRequest.headers.get('x-api-key'), 'fixture-key');
          const call = await httpRequest.json();
          assert.equal(call.method, operation);
          calls.push(call);
          if (call.params.input.payload !== request.input.payload) {
            return Response.json({ jsonrpc: '2.0', id: call.id, error: {
              code: -32009, message: 'Conflict', data: { weftCode: 'Conflict' },
            } });
          }
          const result = calls.length === 1 ? admitted : { outcome: 'replayed', receipt };
          return Response.json({ jsonrpc: '2.0', id: call.id, result });
        },
      });
      assert.deepEqual(await client[operation](request), admitted);
      assert.deepEqual(await client[operation](request), { outcome: 'replayed', receipt });
      assert.deepEqual(calls.map((call) => call.params), [request, request]);
      assert.notEqual(calls[0].id, calls[1].id);
      await assert.rejects(client[operation]({ ...request, input: { ...request.input, payload: 'Different' } }), (error) => {
        assert.ok(error instanceof CatalogClientError);
        assert.deepEqual(error.data, { weftCode: 'Conflict' });
        return true;
      });
      assert.equal(calls.length, 3);

      const page = { nextPageToken: null, reviews: [], total: 0 };
      const reviews = createReviewsClientWithTransport(async () => page);
      assert.deepEqual(await reviews['bureau.reviews.list']({}), page);
      const incomplete = createReviewsClientWithTransport(async () => ({ reviews: [] }));
      await assert.rejects(incomplete['bureau.reviews.list']({}), TypeError);
    `,
  );
  await $`node ${runtime}`.cwd(consumer);
  await $`bun ${runtime}`.cwd(consumer);

  const types = join(consumer, 'verify-bureau-sdk.ts');
  await Bun.write(
    types,
    `
      import { CatalogClientError, type BureauInput, type BureauOutput } from '@lostgradient/bureau-sdk';
      import { createBureauClientWithFetch } from '@lostgradient/bureau-sdk/fetch';
      import { createReviewsClientWithTransport, type ReviewsOperationTypes } from '@lostgradient/bureau-sdk/reviews';

      const client = createBureauClientWithFetch({ baseUrl: 'https://host.example/bureau' });
      const input: BureauInput<'bureau.contexts.input'> = {
        contextId: 'saved-session', input: { id: 'input-1', payload: 'Continue' },
      };
      const response: BureauOutput<'bureau.contexts.input'> = await client['bureau.contexts.input'](input);
      const state: 'admitted' | 'replayed' = response.outcome;
      const reviews = createReviewsClientWithTransport(async () => ({ nextPageToken: null, reviews: [], total: 0 }));
      const items: ReviewsOperationTypes['bureau.reviews.list']['output'] = await reviews['bureau.reviews.list']({});
      export { CatalogClientError, state, items };
    `,
  );
  const tsc = resolve(import.meta.dir, '../../../node_modules/typescript/bin/tsc');
  await $`bun ${tsc} --strict --noEmit --module NodeNext --lib ESNext,DOM,DOM.Iterable ${types}`.cwd(
    consumer,
  );

  const browserEntry = join(consumer, 'browser-bureau-sdk.mjs');
  await Bun.write(
    browserEntry,
    `export { CatalogClientError, createBureauClientWithTransport } from '@lostgradient/bureau-sdk';
     export { createBureauClientWithFetch } from '@lostgradient/bureau-sdk/fetch';
     export { createReviewsClientWithTransport } from '@lostgradient/bureau-sdk/reviews';`,
  );
  const bundle = await Bun.build({ entrypoints: [browserEntry], target: 'browser' });
  if (!bundle.success || bundle.logs.length > 0) {
    throw new Error(bundle.logs.map((log) => log.message).join('\n'));
  }
}
