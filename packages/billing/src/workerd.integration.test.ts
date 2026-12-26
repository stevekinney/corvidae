import { withWorker } from '@lostgradient/workerd-testing';
import { expect, test } from 'bun:test';

test('runs a push and checks a webhook’s signature in workerd', async () => {
  const entry = new URL('./workerd-fixture.ts', import.meta.url).pathname;
  const result = await withWorker({ entry }, async (worker) => {
    const response = await worker.dispatchFetch('https://billing.test/');
    return response.json();
  });
  expect(result).toEqual({
    webhook: [200, 400],
    first: ['create-product', 'create-price', 'create-portal'],
    second: 0,
    amount: 1200,
    conflict: 'StripeInvalidRequestError',
  });
});
