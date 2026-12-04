/**
 * COR-3029 (H9): the metadata a streamed message assembles equals the metadata of the same message
 * returned whole. Annotations arrive in pieces across chunks and accumulate.
 */
import { createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';

import type { GenerateContext } from '@lostgradient/operative/provider-kit';

import { createOpenAIProvider, createOpenAIProviderStream } from '../src/index.ts';
import { sdkOver, servingScripts, type VendorScript } from './chat-completions-fake.ts';

const wireUsage = { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 };

function context(): GenerateContext {
  const conversation = new Conversation();
  conversation.appendUserMessage('Hello');
  return { conversation, step: 0, toolbox: createToolbox([]) };
}

const streaming = { update: () => {}, messageId: 'message' };

const citations = [
  { type: 'url_citation', url_citation: { url: 'https://a.test', title: 'A' } },
  { type: 'url_citation', url_citation: { url: 'https://b.test', title: 'B' } },
];

function chunk(delta: unknown, extra: Record<string, unknown> = {}) {
  return {
    id: 'chatcmpl-test',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'gpt-4o',
    choices: [{ index: 0, delta, ...extra }],
  };
}

function client(script: VendorScript) {
  return sdkOver(servingScripts([script]));
}

describe('metadata assembled from streamed chunks', () => {
  it('equals the metadata of the same message returned whole', async () => {
    const whole = await createOpenAIProvider({
      model: 'gpt-4o',
      client: client({
        rawBody: {
          id: 'chatcmpl-test',
          object: 'chat.completion',
          created: 1,
          model: 'gpt-4o',
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: { role: 'assistant', content: 'Done.', annotations: citations },
            },
          ],
          usage: wireUsage,
        },
      }),
    })(context());

    const streamed = await createOpenAIProviderStream({
      model: 'gpt-4o',
      client: client({
        rawEvents: [
          chunk({ content: 'Done.', annotations: [citations[0]] }),
          chunk({ annotations: [citations[1]] }),
          chunk({}, { finish_reason: 'stop' }),
          { ...chunk({}), choices: [], usage: wireUsage },
        ],
      }),
    })({ ...context(), streaming });

    expect(streamed.metadata).toEqual(whole.metadata);
    expect(streamed.parts).toEqual(whole.parts);
  });
});
