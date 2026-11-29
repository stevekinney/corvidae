/** Usage mapping (AC5): cached and cache-write tokens, the reported cost, and absent fields. */
import { createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';

import type { GenerateContext } from '@lostgradient/operative/provider-kit';

import {
  buildOpenRouterUsage,
  createOpenRouterProvider,
  createOpenRouterProviderStream,
} from '../src/index.ts';
import {
  openRouterCachedResponse,
  openRouterPlainResponse,
  openRouterStreamCachedChunks,
  openRouterStreamPlainChunks,
} from '../src/test/openrouter-fixtures.ts';
import {
  createMockOpenRouterClient,
  createMockOpenRouterStreamingClient,
} from '../src/test/openrouter-mock-clients.ts';

function context(): GenerateContext {
  const conversation = new Conversation();
  conversation.appendUserMessage('Hello');
  return { conversation, step: 0, toolbox: createToolbox([]) };
}

const streaming = { update: () => {}, messageId: 'message' };
const MODEL = 'anthropic/claude-sonnet-4.5';

describe('usage', () => {
  it('maps cached tokens, cache-write tokens and the reported cost from a whole response', async () => {
    const client = createMockOpenRouterClient([openRouterCachedResponse]);

    const { usage } = await createOpenRouterProvider({ model: MODEL, client })(context());

    expect(usage).toEqual({
      prompt: 60,
      completion: 20,
      total: 120,
      cacheReadTokens: 40,
      cacheCreationTokens: 10,
      reportedCost: 0.00123,
    });
  });

  it('maps the same fields from a stream whose usage arrives with a non-empty choices array', async () => {
    const client = createMockOpenRouterStreamingClient([openRouterStreamCachedChunks]);
    const finalChunk = openRouterStreamCachedChunks.at(-1)!;
    expect(finalChunk.choices).toHaveLength(1);

    const { usage, content } = await createOpenRouterProviderStream({ model: MODEL, client })({
      ...context(),
      streaming,
    });

    expect(content).toBe('Hello from OpenRouter!');
    expect(usage).toEqual({
      prompt: 60,
      completion: 20,
      total: 120,
      cacheReadTokens: 40,
      cacheCreationTokens: 10,
      reportedCost: 0.00123,
    });
  });

  it('leaves an absent field absent, never zero, whole and streamed', async () => {
    const whole = await createOpenRouterProvider({
      model: MODEL,
      client: createMockOpenRouterClient([openRouterPlainResponse]),
    })(context());
    const streamed = await createOpenRouterProviderStream({
      model: MODEL,
      client: createMockOpenRouterStreamingClient([openRouterStreamPlainChunks]),
    })({ ...context(), streaming });

    for (const { usage } of [whole, streamed]) {
      expect(usage).toEqual({ prompt: 10, completion: 5, total: 15 });
      for (const field of ['cacheReadTokens', 'cacheCreationTokens', 'reportedCost']) {
        expect(Object.hasOwn(usage!, field)).toBe(false);
      }
    }
  });

  it('keeps a reported cost of zero, a reported cache count of zero, and a zero fresh prompt', () => {
    expect(
      buildOpenRouterUsage({
        prompt_tokens: 50,
        completion_tokens: 1,
        cost: 0,
        prompt_tokens_details: { cached_tokens: 50, cache_write_tokens: 0 },
      }),
    ).toEqual({
      prompt: 0,
      completion: 1,
      total: 51,
      cacheReadTokens: 50,
      cacheCreationTokens: 0,
      reportedCost: 0,
    });
  });

  it('never reports a negative prompt, and drops a cost that is negative or not finite', () => {
    for (const cost of [-0.01, Number.NaN, Number.POSITIVE_INFINITY]) {
      const usage = buildOpenRouterUsage({
        prompt_tokens: 5,
        completion_tokens: 1,
        cost,
        prompt_tokens_details: { cached_tokens: 9 },
      });

      expect(usage.prompt).toBe(0);
      expect(Object.hasOwn(usage, 'reportedCost')).toBe(false);
    }
  });

  it('reads a null prompt_tokens_details as absent', () => {
    expect(
      buildOpenRouterUsage({ prompt_tokens: 7, completion_tokens: 3, prompt_tokens_details: null }),
    ).toEqual({ prompt: 7, completion: 3, total: 10 });
  });
});
