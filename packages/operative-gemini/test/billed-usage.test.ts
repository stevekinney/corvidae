/**
 * COR-3029 (GEM-7): a stream that fails after a chunk reported usage still counts it.
 */
import { describe, expect, it } from 'bun:test';

import { createAgent, withStreaming } from '@lostgradient/operative';
import { ProviderError } from '@lostgradient/operative/provider-kit';

import { createGeminiProvider, createGeminiProviderStream } from '../src/index.ts';
import { geminiClient, installFetch, servingScripts } from './generate-content-fake.ts';

describe('billed usage when a Gemini stream fails, through an agent', () => {
  it('carries the usage when a whole response has a part that cannot be read', async () => {
    const reply = {
      candidates: [{ content: { parts: [null] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1, totalTokenCount: 6 },
    };
    const generate = createGeminiProvider({
      model: 'gemini-2.5-flash',
      client: { models: { generateContent: async () => reply as never } },
    });

    const result = await createAgent({ generate }).run('Go.').result();

    expect(result.finishReason).toBe('error');
    expect((result.error as { cause?: unknown }).cause).toBeInstanceOf(ProviderError);
    expect(result.usage).toMatchObject({ prompt: 5, completion: 1, total: 6 });
  });

  it('counts the usage a chunk reported before the socket reset', async () => {
    const generate = withStreaming(
      createGeminiProviderStream({ model: 'gemini-2.5-flash', client: geminiClient() }),
    );
    installFetch(
      servingScripts([
        {
          rawChunks: [
            { usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1, totalTokenCount: 6 } },
          ],
          resetAfterChunks: true,
        },
      ]),
    );

    const result = await createAgent({ generate }).run('Go.').result();

    expect(result.finishReason).toBe('error');
    expect((result.error as { cause?: unknown }).cause).toBeInstanceOf(ProviderError);
    expect(result.usage).toMatchObject({ prompt: 5, completion: 1, total: 6 });
  });
});
