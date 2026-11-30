import * as ai from '@tanstack/ai';
import * as typesafe from '@tanstack/ai-typesafe';
import type { TypesafePeers } from './index.ts';
import { runRuntimeSmoke } from './runtime-smoke.ts';

export default {
  async fetch(): Promise<Response> {
    try {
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
      return new Response('ok');
    } catch (error) {
      return new Response(error instanceof Error ? error.stack : String(error), { status: 500 });
    }
  },
};
