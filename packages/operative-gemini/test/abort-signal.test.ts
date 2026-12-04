/**
 * COR-3029 (GEM-8): the run's abort signal reaches the request, so an aborted run cancels the call
 * at the provider instead of leaving it generating and billing.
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

const script: GenerateScript = {
  parts: [textPart('Done.')],
  finishReason: 'STOP',
  usage: { prompt: 5, candidates: 1 },
};

describe('the run signal on a Gemini request, through an agent', () => {
  for (const mode of ['whole', 'streamed'] as const) {
    it(`aborts the request's signal when the run's signal aborts, ${mode}`, async () => {
      const client = geminiClient();
      const generate =
        mode === 'whole'
          ? createGeminiProvider({ model: 'gemini-2.5-flash', client })
          : withStreaming(createGeminiProviderStream({ model: 'gemini-2.5-flash', client }));
      const serving = servingScripts([script]);
      installFetch(serving);
      const controller = new AbortController();

      await createAgent({ generate }).run('Go.', { signal: controller.signal }).result();

      const sent = serving.requests[0]?.signal;
      expect(sent).toBeDefined();
      expect(sent?.aborted).toBe(false);
      controller.abort();
      expect(sent?.aborted).toBe(true);
    });
  }
});
