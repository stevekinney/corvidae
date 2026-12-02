import * as ai from '@tanstack/ai';
import * as typesafe from '@tanstack/ai-typesafe';
import { test } from 'bun:test';

import type { TypesafePeers } from './index.ts';
import { runRuntimeSmoke } from './runtime-smoke.ts';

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
    globalThis.fetch,
  );
});
