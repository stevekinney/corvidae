/**
 * COR-3232: an unmapped block is refused only after the response stated its terminal stop, and says
 * so, because only then are the counts beside it the provider's final ones.
 */
import { createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';

import { withStreaming, type GenerateFunction } from '@lostgradient/operative';
import { isProviderContractError } from '@lostgradient/operative/provider-kit';

import {
  createOpenAIProvider,
  createOpenAIProviderStream,
  createOpenAIResponsesProvider,
} from '../src/index.ts';
import { sdkOver, servingScripts, type VendorScript } from './chat-completions-fake.ts';
import { createResponsesFake } from './responses-fake.ts';

const context = () => {
  const conversation = new Conversation();
  conversation.appendUserMessage('Go.');
  return { conversation, step: 0, toolbox: createToolbox([]) };
};

async function stopSeenOf(generate: GenerateFunction) {
  const error = await generate(context()).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(isProviderContractError(error)).toBe(true);
  return (error as { stopSeen: boolean }).stopSeen;
}

const head = { id: 'chatcmpl-test', created: 1, model: 'gpt-4o' };
const custom = { id: 'call_1', type: 'custom', custom: { name: 'run', input: 'x' } };

function chat(message: Record<string, unknown>): VendorScript {
  const chunk = (choices: unknown[]) => ({ ...head, object: 'chat.completion.chunk', choices });
  return {
    rawBody: {
      ...head,
      object: 'chat.completion',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', ...message } }],
    },
    rawEvents: [
      chunk([{ index: 0, delta: { tool_calls: [{ index: 0, ...custom }] } }]),
      chunk([{ index: 0, delta: {}, finish_reason: 'stop' }]),
    ],
  };
}

const chatOptions = (script: VendorScript) => ({
  model: 'gpt-4o',
  client: sdkOver(servingScripts([script])),
});

describe('an unmapped block from OpenAI', () => {
  it.each([
    { block: 'an unmapped message field', message: { content: 'hi', audio: { id: 'a' } } },
    { block: 'a custom tool call', message: { content: null, tool_calls: [custom] } },
  ])('came after the stop when it is $block', async ({ message }) => {
    expect(await stopSeenOf(createOpenAIProvider(chatOptions(chat(message))))).toBe(true);
  });

  it('came after the stop when a stream carried a custom tool call', async () => {
    const generate = withStreaming(createOpenAIProviderStream(chatOptions(chat({}))));
    expect(await stopSeenOf(generate)).toBe(true);
  });

  it('came after the stop when it is a Responses output item', async () => {
    const generate = createOpenAIResponsesProvider({
      model: 'gpt-4o',
      client: createResponsesFake([{ otherItems: [{ type: 'mystery' }] }]).sdk(),
    });
    expect(await stopSeenOf(generate)).toBe(true);
  });
});
