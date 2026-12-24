/**
 * COR-3520: a stream that has said how it stopped keeps that answer, whatever arrives later
 * without one.
 */
import { createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';

import { withStreaming, type GenerateFunction } from '@lostgradient/operative';
import { isProviderContractError } from '@lostgradient/operative/provider-kit';

import { createGeminiProvider, createGeminiProviderStream } from '../src/index.ts';

const context = () => {
  const conversation = new Conversation();
  conversation.appendUserMessage('Go.');
  return { conversation, step: 0, toolbox: createToolbox([]) };
};

/** A client whose stream hands each chunk over as it is: the SDK's own reader drops a `null`. */
const streaming = (...chunks: unknown[]): GenerateFunction =>
  withStreaming(
    createGeminiProviderStream({
      model: 'gemini-2.5-flash',
      client: {
        models: {
          generateContentStream: async () =>
            (async function* () {
              yield* chunks;
            })(),
        },
      } as never,
    }),
  );

const text = (value: string) => ({ content: { parts: [{ text: value }] } });
const answer = { candidates: [text('the whole ')] };
const stopped = { candidates: [{ ...text('answer'), finishReason: 'STOP' }] };
const nullStop = { candidates: [{ finishReason: null }] };
const usageMetadata = { promptTokenCount: 9, candidatesTokenCount: 4, totalTokenCount: 13 };

async function failureOf(generate: GenerateFunction) {
  const error = await generate(context()).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(isProviderContractError(error)).toBe(true);
  return error as { stop?: string; rawStop?: string };
}

describe('a Gemini stream that stopped and then sent a chunk without a stop', () => {
  it.each([
    { later: 'whose finishReason is null', chunk: nullStop },
    { later: 'with no candidate', chunk: {} },
    { later: 'with an empty candidate list', chunk: { candidates: [] } },
    { later: 'whose candidate states no finishReason', chunk: { candidates: [{}] } },
  ])('completes with the whole text after a chunk $later', async ({ chunk }) => {
    const response = await streaming(answer, stopped, chunk)(context());

    expect(response.content).toBe('the whole answer');
  });

  it('counts the usage of a last chunk that carries only usage', async () => {
    const response = await streaming(answer, stopped, { usageMetadata })(context());

    expect(response.content).toBe('the whole answer');
    expect(response.usage).toEqual({ prompt: 9, completion: 4, total: 13 });
  });

  it('keeps a safety stop when a null follows', async () => {
    const safety = { candidates: [{ ...text('part'), finishReason: 'SAFETY' }] };

    const error = await failureOf(streaming(safety, nullStop));

    expect(error).toMatchObject({ stop: 'content-filter', rawStop: 'SAFETY' });
  });

  it('takes a later chunk that states a different reason', async () => {
    const safety = { candidates: [{ finishReason: 'SAFETY' }] };

    const error = await failureOf(streaming(answer, stopped, safety));

    expect(error).toMatchObject({ stop: 'content-filter', rawStop: 'SAFETY' });
  });

  it.each([null, {}])('keeps a blocked prompt when %p feedback follows', async (later) => {
    const blocked = { promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } };

    const error = await failureOf(streaming(blocked, { promptFeedback: later }));

    expect(error).toMatchObject({ stop: 'content-filter', rawStop: 'PROHIBITED_CONTENT' });
  });
});

describe('a Gemini response that never states a stop', () => {
  it.each([
    { stream: 'whose only finishReason is null', chunks: [answer, nullStop] },
    { stream: 'with no finishReason', chunks: [answer, {}] },
  ])('counts a stream $stream as cut off', async ({ chunks }) => {
    const error = await failureOf(streaming(...chunks));

    expect(error.stop).toBe('no-terminal-signal');
    expect(error.rawStop).toBeUndefined();
  });

  it('counts a whole response whose finishReason is null as cut off', async () => {
    const generate = createGeminiProvider({
      model: 'gemini-2.5-flash',
      client: {
        models: {
          generateContent: async () =>
            ({ candidates: [{ ...text('part'), finishReason: null }] }) as never,
        },
      },
    });

    const error = await failureOf(generate);

    expect(error.stop).toBe('no-terminal-signal');
  });
});
