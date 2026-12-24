import { withWorker } from '@lostgradient/workerd-testing';
import { expect, test } from 'bun:test';

test('runs a push against the stand-in in workerd', async () => {
  const entry = new URL('./workerd-fixture.ts', import.meta.url).pathname;
  const result = await withWorker({ entry }, async (worker) => {
    const response = await worker.dispatchFetch('https://billing.test/');
    return response.json();
  });
  expect(result).toEqual({
    first: ['create-product', 'create-price', 'create-portal'],
    second: 0,
    amount: 1200,
    conflict: 'StripeInvalidRequestError',
  });
});
