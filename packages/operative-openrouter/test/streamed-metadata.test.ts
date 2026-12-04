/**
 * COR-3029 (H9): the metadata a streamed message assembles equals the metadata of the same message
 * returned whole. `reasoning_details` and `annotations` arrive in pieces across chunks; OpenRouter
 * documents that `reasoning_details` entries sharing an `index` are one entry in pieces.
 */
import { createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';

import type { GenerateContext } from '@lostgradient/operative/provider-kit';

import { createOpenRouterProvider, createOpenRouterProviderStream } from '../src/index.ts';
import { servingScripts, type VendorScript } from './chat-completions-fake.ts';

const MODEL = 'anthropic/claude-sonnet-4.5';
const wireUsage = { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 };

function context(): GenerateContext {
  const conversation = new Conversation();
  conversation.appendUserMessage('Hello');
  return { conversation, step: 0, toolbox: createToolbox([]) };
}

const streaming = { update: () => {}, messageId: 'message' };

const reasoningText = {
  type: 'reasoning.text',
  index: 0,
  format: 'anthropic-claude-v1',
  text: 'Let me think. Then act.',
  signature: 'sig-1',
};
const reasoningEncrypted = {
  type: 'reasoning.encrypted',
  index: 1,
  format: 'anthropic-claude-v1',
  data: 'abcdef',
};
const citations = [
  { type: 'url_citation', url_citation: { url: 'https://a.test', title: 'A' } },
  { type: 'url_citation', url_citation: { url: 'https://b.test', title: 'B' } },
];

function chunk(delta: unknown, extra: Record<string, unknown> = {}) {
  return {
    id: 'gen-test',
    object: 'chat.completion.chunk',
    created: 1,
    model: MODEL,
    choices: [{ index: 0, delta, ...extra }],
  };
}

function served(script: VendorScript) {
  return { model: MODEL, apiKey: 'sk-or-test', fetch: servingScripts([script]) };
}

describe('metadata assembled from streamed chunks', () => {
  it('equals the metadata of the same message returned whole', async () => {
    const whole = await createOpenRouterProvider(
      served({
        rawBody: {
          id: 'gen-test',
          object: 'chat.completion',
          created: 1,
          model: MODEL,
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: 'Done.',
                reasoning_details: [reasoningText, reasoningEncrypted],
                annotations: citations,
              },
            },
          ],
          usage: wireUsage,
        },
      }),
    )(context());

    const streamed = await createOpenRouterProviderStream(
      served({
        rawEvents: [
          chunk({
            content: 'Done.',
            reasoning_details: [{ ...reasoningText, text: 'Let me think. ', signature: undefined }],
          }),
          chunk({
            reasoning_details: [{ ...reasoningText, text: 'Then act.' }],
            annotations: [citations[0]],
          }),
          chunk({ reasoning_details: [reasoningEncrypted], annotations: [citations[1]] }),
          chunk({}, { finish_reason: 'stop' }),
          {
            id: 'gen-test',
            object: 'chat.completion.chunk',
            created: 1,
            model: MODEL,
            choices: [],
            usage: wireUsage,
          },
        ],
      }),
    )({ ...context(), streaming });

    expect(streamed.metadata).toEqual(whole.metadata);
    expect(streamed.parts).toEqual(whole.parts);
  });
});
