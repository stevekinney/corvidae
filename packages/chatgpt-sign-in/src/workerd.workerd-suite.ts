import { expect, test } from 'bun:test';

import { createHarness } from './harness.test-support.ts';

test('completes a sign-in and a renewal under workerd against a fake fetch', async () => {
  const harness = await createHarness();
  const session = await harness.signInNewAccount();
  expect(session.signedIn).toBe(true);
  expect(session.clientId).toBe('issued-client-1');
  const first = await harness.signIn.getAccessToken(session.clientId);
  harness.clock.time += 58 * 60_000;
  const renewed = await harness.signIn.getAccessToken(session.clientId);
  expect(renewed.accessToken).not.toBe(first.accessToken);
  const awaited1 = await harness.readRecord(session.clientId);
  expect(awaited1.tokens?.accessToken).toBe(renewed.accessToken);
});
