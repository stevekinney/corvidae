/**
 * COR-3232: an unmapped part says whether the response had stated its terminal stop, because only
 * then are the counts beside it the provider's final ones.
 */
import { createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';

import { withStreaming, type GenerateFunction } from '@lostgradient/operative';
import { isProviderContractError } from '@lostgradient/operative/provider-kit';

import { createGeminiProvider, createGeminiProviderStream } from '../src/index.ts';
import { geminiClient, installFetch, servingScripts } from './generate-content-fake.ts';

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

const reply = (finishReason?: string) => ({
  candidates: [
    { content: { parts: [{ mystery: {} }] }, ...(finishReason ? { finishReason } : {}) },
  ],
  usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 1, totalTokenCount: 10 },
});

const responses = [
  { response: 'that stated its stop', finishReason: 'STOP', seen: true },
  { response: 'that stated none', finishReason: undefined, seen: false },
];

describe('an unmapped part', () => {
  it.each(responses)('says so of a whole response $response', async ({ finishReason, seen }) => {
    const generate = createGeminiProvider({
      model: 'gemini-2.5-flash',
      client: { models: { generateContent: async () => reply(finishReason) as never } },
    });
    expect(await stopSeenOf(generate)).toBe(seen);
  });

  it.each(responses)('says so of a stream $response', async ({ finishReason, seen }) => {
    installFetch(servingScripts([{ rawChunks: [reply(finishReason)] }]));
    const generate = withStreaming(
      createGeminiProviderStream({ model: 'gemini-2.5-flash', client: geminiClient() }),
    );
    expect(await stopSeenOf(generate)).toBe(seen);
  });
});
