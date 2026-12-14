import { expect, test } from 'bun:test';

import { runRuntimeSmoke } from './runtime-smoke.ts';

let outboundRequests = 0;
// Bun's `typeof fetch` also carries `preconnect`, which the smoke never calls.
const countingFetch = ((...parameters: Parameters<typeof fetch>) => {
  outboundRequests += 1;
  return globalThis.fetch(...parameters);
}) as typeof fetch;

test('operative-openai runtime smoke', async () => {
  await runRuntimeSmoke(countingFetch);
  // One Chat Completions request, one Responses request, and one on a ChatGPT plan.
  expect(outboundRequests).toBe(3);
});
