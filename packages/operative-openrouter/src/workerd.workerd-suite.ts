import { expect, test } from 'bun:test';

import { runRuntimeSmoke } from './runtime-smoke.ts';

let outboundRequests = 0;
// Bun's `typeof fetch` also carries `preconnect`, which the smoke never calls.
const countingFetch = ((...parameters: Parameters<typeof fetch>) => {
  outboundRequests += 1;
  return globalThis.fetch(...parameters);
}) as typeof fetch;

test('operative-openrouter runtime smoke', async () => {
  await runRuntimeSmoke(countingFetch);
  expect(outboundRequests).toBe(1);
});
