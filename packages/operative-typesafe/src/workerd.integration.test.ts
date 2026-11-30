import { withWorker } from '@lostgradient/workerd-testing';
import { expect, test } from 'bun:test';

const entry = new URL('./workerd-fixture.test-support.ts', import.meta.url).pathname;

test('operative-typesafe runs under workerd', async () => {
  let calls = 0;
  const outboundService = (request: Request) => {
    calls += 1;
    expect(request.method).toBe('POST');
    return Response.json({
      model: 'jev-smoke',
      answers: { decision: { type: 'noul', noul: 1 } },
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  };
  await withWorker({ entry, outboundService }, async ({ dispatchFetch }) => {
    const response = await dispatchFetch('https://smoke.test/');
    const body = await response.text();
    expect(body).toBe('ok');
    expect(response.status).toBe(200);
    expect(calls).toBe(1);
  });
});
