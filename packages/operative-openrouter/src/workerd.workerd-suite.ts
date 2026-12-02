import { expect, test } from 'bun:test';

import { runRuntimeSmoke } from './runtime-smoke.ts';

let outboundRequests = 0;
const countingFetch: typeof fetch = (...parameters) => {
  outboundRequests += 1;
  return globalThis.fetch(...parameters);
};

test('operative-openrouter runtime smoke', async () => {
  await runRuntimeSmoke(countingFetch);
  expect(outboundRequests).toBe(1);
});
