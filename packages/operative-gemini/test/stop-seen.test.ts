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

const reply = (finishReason?: string | null, part: object = { mystery: {} }) => ({
  candidates: [
    { content: { parts: [part] }, ...(finishReason === undefined ? {} : { finishReason }) },
  ],
  usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 1, totalTokenCount: 10 },
});

const responses = [
  { response: 'that stated its stop', finishReason: 'STOP', seen: true },
  { response: 'that stated none', finishReason: undefined, seen: false },
  { response: 'whose stop is null', finishReason: null, seen: false },
];

describe('a response whose stop is null', () => {
  /** A stop error with no raw value is one whose counts are not read as final. */
  async function rawStopOf(generate: GenerateFunction) {
    const error = await generate(context()).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(isProviderContractError(error)).toBe(true);
    return (error as { rawStop?: unknown }).rawStop;
  }

  it('states no raw stop, whole', async () => {
    const generate = createGeminiProvider({
      model: 'gemini-2.5-flash',
      client: {
        models: { generateContent: async () => reply(null, { text: 'part' }) as never },
      },
    });
    expect(await rawStopOf(generate)).toBeUndefined();
  });

  it('states no raw stop, streamed', async () => {
    installFetch(servingScripts([{ rawChunks: [reply(null, { text: 'part' })] }]));
    const generate = withStreaming(
      createGeminiProviderStream({ model: 'gemini-2.5-flash', client: geminiClient() }),
    );
    expect(await rawStopOf(generate)).toBeUndefined();
  });
});

/** A client whose stream hands the chunk over as it is: the SDK's own reader drops a `null`. */
const handingOver = (chunk: unknown) =>
  createGeminiProviderStream({
    model: 'gemini-2.5-flash',
    client: {
      models: {
        generateContentStream: async () =>
          (async function* () {
            yield chunk;
          })(),
      },
    } as never,
  });

describe('a stream whose stop is null, handed over by the client', () => {
  it('says an unmapped part saw no stop', async () => {
    expect(await stopSeenOf(withStreaming(handingOver(reply(null))))).toBe(false);
  });
});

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
