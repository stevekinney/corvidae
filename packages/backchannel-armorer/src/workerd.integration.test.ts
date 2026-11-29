import { withWorker } from '@lostgradient/workerd-testing';
import { expect, test } from 'bun:test';

const entry = new URL('./workerd-fixture.test-support.ts', import.meta.url).pathname;

test('backchannel-armorer runs under workerd', async () => {
  await withWorker({ entry }, async ({ dispatchFetch }) => {
    const response = await dispatchFetch('https://smoke.test/');
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('ok');
  });
});
