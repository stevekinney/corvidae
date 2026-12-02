import * as ai from '@tanstack/ai';
import * as typesafe from '@tanstack/ai-typesafe';
import { expect, test } from 'bun:test';

import type { TypesafePeers } from './index.ts';
import { runRuntimeSmoke } from './runtime-smoke.ts';

let outboundRequests = 0;
// Bun's `typeof fetch` also carries `preconnect`, which the smoke never calls.
const countingFetch = ((...parameters: Parameters<typeof fetch>) => {
  outboundRequests += 1;
  return globalThis.fetch(...parameters);
}) as typeof fetch;

test('operative-typesafe runtime smoke', async () => {
  await runRuntimeSmoke(
    {
      resolve() {},
      async load() {
        return {
          decide: ai.decide as unknown as TypesafePeers['decide'],
          boolean: ai.boolean,
          choice: ai.choice,
          score: ai.score,
          createTypesafeDecider: typesafe.createTypesafeDecider,
        };
      },
    },
    countingFetch,
  );
  expect(outboundRequests).toBe(1);
});
