import { CatalogClientError } from '@lostgradient/bureau-sdk';
import { createBureauClientWithFetch } from '@lostgradient/bureau-sdk/fetch';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { expect, test } from 'bun:test';
import { startSignedInRefundFixture } from './signed-in-refund.test-support.ts';

test('the standalone Bureau Fetch client calls the selected operations through the listener', async () => {
  let pauseMachineRequest: (() => Promise<void>) | undefined;
  const fixture = await startSignedInRefundFixture({
    async beforeResolveMembership(subject) {
      if (subject === 'api-key-caller') await pauseMachineRequest?.();
    },
  });
  const baseUrl = new URL('/bureau', fixture.host.url).href;
  const machine = createBureauClientWithFetch({ baseUrl, headers: { 'x-api-key': 'machine' } });
  try {
    const principal = await machine['weft.system.principal']({});
    expect(principal).toMatchObject({ workspace: { actorId: 'api-key-caller' } });

    const reviewId = await fixture.requestRefund();
    const reviewer = (cookie: string) =>
      createBureauClientWithFetch({
        baseUrl,
        headers: { cookie, host: 'settings.example', origin: 'https://settings.example' },
      });
    const admin = reviewer(await fixture.signIn('admin'));
    const member = reviewer(await fixture.signIn('member'));
    expect(await admin['bureau.reviews.get']({ id: reviewId })).toMatchObject({ id: reviewId });

    const invalid = await rejectionOf(admin['bureau.reviews.get']({ id: '' }));
    expect(invalid).toBeInstanceOf(CatalogClientError);
    expect(invalid).toMatchObject({
      operationName: 'bureau.reviews.get',
      data: { weftCode: 'InvalidParams' },
    });

    const foreign = await rejectionOf(member['bureau.reviews.get']({ id: reviewId }));
    const missing = await rejectionOf(member['bureau.reviews.get']({ id: 'missing-review' }));
    for (const error of [foreign, missing]) {
      expect(error).toBeInstanceOf(CatalogClientError);
      expect(error).toMatchObject({
        operationName: 'bureau.reviews.get',
        data: { weftCode: 'NotFound' },
      });
    }

    const unauthenticated = await fixture.send('/bureau/jsonrpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://settings.example' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'weft.system.principal', params: {} }),
    });
    await unauthenticated.body?.cancel();
    expect(unauthenticated.status).toBe(401);

    for (const deadline of [false, true]) {
      const admitted = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      pauseMachineRequest = () => {
        admitted.resolve();
        return release.promise;
      };
      const controller = new AbortController();
      const pending = rejectionOf(
        machine['weft.system.principal']({}, { signal: controller.signal }),
      );
      try {
        await Promise.race([
          admitted.promise,
          pending.then((error) => {
            throw error;
          }),
        ]);
        if (deadline) {
          // Start the deadline only after the real listener has received the request.
          const timeout = AbortSignal.timeout(0);
          timeout.addEventListener('abort', () => controller.abort(timeout.reason), { once: true });
        } else {
          controller.abort();
        }
        expect(await pending).toMatchObject({ name: deadline ? 'TimeoutError' : 'AbortError' });
      } finally {
        pauseMachineRequest = undefined;
        release.resolve();
      }
    }
    expect(await machine['weft.system.principal']({})).toEqual(principal);
  } finally {
    await fixture.close();
  }
  expect(await rejectionOf(fetch(baseUrl))).toBeInstanceOf(Error);
});
