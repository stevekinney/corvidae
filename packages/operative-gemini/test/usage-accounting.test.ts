/**
 * COR-3029 (GEM-4): thinking tokens count as completion and tool-use prompt tokens as prompt.
 * Gemini bills both and states that `totalTokenCount` is the sum of `promptTokenCount`,
 * `candidatesTokenCount`, `toolUsePromptTokenCount` and `thoughtsTokenCount`; `promptTokenCount`
 * includes the cached content. Cost estimation prices `prompt` and `completion` only, so a
 * thinking-heavy run was under-costed.
 */
import { describe, expect, it } from 'bun:test';

import { createAgent, withStreaming } from '@lostgradient/operative';

import { createGeminiProvider, createGeminiProviderStream } from '../src/index.ts';
import {
  geminiClient,
  installFetch,
  servingScripts,
  textPart,
  type GenerateScript,
} from './generate-content-fake.ts';

const MODEL = 'gemini-2.5-flash';
const script: GenerateScript = {
  parts: [textPart('Done.')],
  finishReason: 'STOP',
  usage: {
    prompt: 100,
    candidates: 10,
    total: 1000,
    extra: { thoughtsTokenCount: 700, toolUsePromptTokenCount: 190, cachedContentTokenCount: 40 },
  },
};
// One unit of cost per token, so the estimate is the token count the run is billed for.
const costEstimation = {
  model: MODEL,
  pricing: {
    customPricing: {
      [MODEL]: { promptCostPerMillionTokens: 1_000_000, completionCostPerMillionTokens: 1_000_000 },
    },
  },
};

describe('Gemini usage, through an agent with a priced model', () => {
  for (const mode of ['whole', 'streamed'] as const) {
    it(`counts thinking as completion and tool-use prompt as prompt, ${mode}`, async () => {
      const client = geminiClient();
      const generate =
        mode === 'whole'
          ? createGeminiProvider({ model: MODEL, client })
          : withStreaming(createGeminiProviderStream({ model: MODEL, client }));
      installFetch(servingScripts([script]));

      const result = await createAgent({ generate, costEstimation }).run('Go.').result();

      expect(result.usage).toMatchObject({
        prompt: 250,
        completion: 710,
        total: 1000,
        cacheReadTokens: 40,
      });
      // Prompt plus completion plus cache reads is the vendor's total for this payload.
      expect(250 + 710 + 40).toBe(1000);
      expect(result.costEstimate?.totalCost).toBe(250 + 710);
    });
  }
});
