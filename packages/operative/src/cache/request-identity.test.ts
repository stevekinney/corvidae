/**
 * COR-3029 (LOOP-6): a cached response is served only to the request it answered. The key covers
 * every part of the request that changes the answer, and a hit replays neither the billed usage
 * nor the tool-call ids of the response it stored.
 */
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { createTool } from 'armorer';
import { createTestToolbox } from 'armorer/testing';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';
import { z } from 'zod';

import type { GenerateContext, GenerateFunction, GenerateResponse } from '../types';
import { conversationHashKey, lastMessageKey } from './cache-keys';
import { withCacheMetrics } from './cache-metrics';
import { withCache } from './with-cache';

function historyWithToolResult(output: string): Conversation {
  const conversation = new Conversation();
  conversation.appendUserMessage('What is the weather?');
  conversation.appendToolCall({ id: 'call-1', name: 'weather', arguments: { city: 'Denver' } });
  conversation.appendToolResult({ callId: 'call-1', outcome: 'success', content: output });
  return conversation;
}

function contextFor(
  conversation: Conversation,
  overrides: Partial<GenerateContext> = {},
): GenerateContext {
  return { conversation, step: 1, toolbox: createTestToolbox([]), ...overrides };
}

function countingGenerate(responses: GenerateResponse[]): GenerateFunction & { calls: number } {
  let calls = 0;
  const generate: GenerateFunction = async () => {
    const response = responses[Math.min(calls, responses.length - 1)]!;
    calls += 1;
    return response;
  };
  return Object.defineProperty(generate, 'calls', { get: () => calls }) as GenerateFunction & {
    calls: number;
  };
}

describe.each([['conversationHashKey', conversationHashKey]] as const)(
  '%s covers the whole request',
  (_name, keyOf) => {
    it('differs when only a tool result differs', () => {
      const sunny = keyOf(contextFor(historyWithToolResult('sunny')));
      const stormy = keyOf(contextFor(historyWithToolResult('stormy')));
      expect(sunny).not.toBe(stormy);
    });

    it('differs when only a tool call argument differs', () => {
      const denver = historyWithToolResult('ok');
      const other = new Conversation();
      other.appendUserMessage('What is the weather?');
      other.appendToolCall({ id: 'call-1', name: 'weather', arguments: { city: 'Boulder' } });
      other.appendToolResult({ callId: 'call-1', outcome: 'success', content: 'ok' });
      expect(keyOf(contextFor(denver))).not.toBe(keyOf(contextFor(other)));
    });

    it('differs when only the response format differs', () => {
      const conversation = historyWithToolResult('ok');
      expect(keyOf(contextFor(conversation, { responseFormat: { type: 'json' } }))).not.toBe(
        keyOf(contextFor(conversation, { responseFormat: { type: 'text' } })),
      );
    });

    it('differs when only the maximum tokens differ', () => {
      const conversation = historyWithToolResult('ok');
      expect(keyOf(contextFor(conversation, { maximumTokens: 10 }))).not.toBe(
        keyOf(contextFor(conversation, { maximumTokens: 4000 })),
      );
    });

    it('differs when only the tool choice differs', () => {
      const conversation = historyWithToolResult('ok');
      expect(keyOf(contextFor(conversation, { toolChoice: 'none' }))).not.toBe(
        keyOf(contextFor(conversation, { toolChoice: 'auto' })),
      );
    });

    it('differs when only a tool definition differs', () => {
      const conversation = historyWithToolResult('ok');
      const narrow = createTool({
        name: 'weather',
        description: 'Reads the weather',
        input: z.object({ city: z.string() }),
        execute: async () => 'ok',
      });
      const wide = createTool({
        name: 'weather',
        description: 'Reads the weather',
        input: z.object({ city: z.string(), unit: z.string() }),
        execute: async () => 'ok',
      });
      expect(keyOf(contextFor(conversation, { toolbox: createTestToolbox([narrow]) }))).not.toBe(
        keyOf(contextFor(conversation, { toolbox: createTestToolbox([wide]) })),
      );
    });
  },
);

describe('lastMessageKey', () => {
  it('differs when only the response format or the maximum tokens differ', () => {
    const conversation = historyWithToolResult('ok');
    const base = lastMessageKey(contextFor(conversation));
    expect(lastMessageKey(contextFor(conversation, { responseFormat: { type: 'json' } }))).not.toBe(
      base,
    );
    expect(lastMessageKey(contextFor(conversation, { maximumTokens: 5 }))).not.toBe(base);
  });
});

describe('withCache serves each request its own answer', () => {
  it('does not answer a request that differs only in a tool result from another', async () => {
    const generate = countingGenerate([
      { content: 'Sunny.', toolCalls: [] },
      { content: 'Stormy.', toolCalls: [] },
    ]);
    const cached = withCache(generate, { store: textValueStore(new MemoryStorage()) });

    const first = await cached(contextFor(historyWithToolResult('sunny')));
    const second = await cached(contextFor(historyWithToolResult('stormy')));

    expect(first.content).toBe('Sunny.');
    expect(second.content).toBe('Stormy.');
    expect(generate.calls).toBe(2);
  });

  it('does not answer a request that differs only in its response format or token cap', async () => {
    const generate = countingGenerate([
      { content: 'plain', toolCalls: [] },
      { content: '{"json":true}', toolCalls: [] },
      { content: 'short', toolCalls: [] },
    ]);
    const cached = withCache(generate, { store: textValueStore(new MemoryStorage()) });
    const conversation = historyWithToolResult('ok');

    const plain = await cached(contextFor(conversation));
    const json = await cached(contextFor(conversation, { responseFormat: { type: 'json' } }));
    const short = await cached(contextFor(conversation, { maximumTokens: 5 }));

    expect([plain.content, json.content, short.content]).toEqual([
      'plain',
      '{"json":true}',
      'short',
    ]);
    expect(generate.calls).toBe(3);
  });

  it('serves a hit with the same content and no billed usage', async () => {
    const generate = countingGenerate([
      { content: 'Hi', toolCalls: [], usage: { prompt: 100, completion: 50, total: 150 } },
    ]);
    const cached = withCache(generate, { store: textValueStore(new MemoryStorage()) });
    const conversation = historyWithToolResult('ok');

    const miss = await cached(contextFor(conversation));
    const hit = await cached(contextFor(conversation));

    expect(generate.calls).toBe(1);
    expect(miss.usage).toEqual({ prompt: 100, completion: 50, total: 150 });
    expect(hit.content).toBe('Hi');
    expect(hit.usage).toBeUndefined();
  });

  it('serves a hit with fresh tool-call ids, so a replay in a later step does not repeat one', async () => {
    const generate = countingGenerate([
      {
        content: '',
        toolCalls: [{ id: 'call-1', name: 'weather', arguments: { city: 'Denver' } }],
      },
    ]);
    const cached = withCache(generate, { store: textValueStore(new MemoryStorage()) });
    const conversation = new Conversation();
    conversation.appendUserMessage('Weather?');

    const miss = await cached(contextFor(conversation));
    const hit = await cached(contextFor(conversation));

    expect(generate.calls).toBe(1);
    expect(miss.toolCalls[0]?.id).toBe('call-1');
    expect(hit.toolCalls).toHaveLength(1);
    expect(hit.toolCalls[0]?.id).toBeString();
    expect(hit.toolCalls[0]?.id).not.toBe('call-1');
    expect(hit.toolCalls[0]?.name).toBe('weather');
    expect(hit.toolCalls[0]?.arguments).toEqual({ city: 'Denver' });
  });

  it('does not carry the stored response row id into a hit', async () => {
    const generate = countingGenerate([
      { content: 'Hi', toolCalls: [], messageAppended: true, messageId: 'run:step:1' },
    ]);
    const cached = withCache(generate, { store: textValueStore(new MemoryStorage()) });
    const conversation = new Conversation();
    conversation.appendUserMessage('Hello');

    await cached(contextFor(conversation));
    const hit = await cached(contextFor(conversation));

    expect(hit.messageAppended).toBeUndefined();
    expect(hit.messageId).toBeUndefined();
  });

  it('counts the tokens a hit saved under the last-message key strategy', async () => {
    const generate = countingGenerate([
      { content: 'Hi', toolCalls: [], usage: { prompt: 100, completion: 50, total: 150 } },
    ]);
    const { generate: cached, metrics } = withCacheMetrics(generate, {
      store: textValueStore(new MemoryStorage()),
      keyStrategy: 'last-message',
    });
    // Two histories with the same last user message: one key under this strategy, two under any
    // key that covers the whole history.
    const short = new Conversation();
    short.appendUserMessage('Hello');
    const long = new Conversation();
    long.appendUserMessage('Earlier');
    long.appendUserMessage('Hello');

    await cached(contextFor(short));
    await cached(contextFor(long));

    expect(generate.calls).toBe(1);
    expect(metrics.hits).toBe(1);
    expect(metrics.totalSavedTokens).toBe(150);
  });

  it('still reports the tokens a hit saved through withCacheMetrics', async () => {
    const generate = countingGenerate([
      { content: 'Hi', toolCalls: [], usage: { prompt: 100, completion: 50, total: 150 } },
    ]);
    const { generate: cached, metrics } = withCacheMetrics(generate, {
      store: textValueStore(new MemoryStorage()),
    });
    const conversation = historyWithToolResult('ok');

    await cached(contextFor(conversation));
    const hit = await cached(contextFor(conversation));

    expect(hit.usage).toBeUndefined();
    expect(metrics.hits).toBe(1);
    expect(metrics.totalSavedTokens).toBe(150);
  });
});
