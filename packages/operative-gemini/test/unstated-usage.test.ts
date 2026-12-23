/**
 * COR-3232: a count the provider left out is named in `TokenUsage.unstated`; a stated one, zero
 * included, is not.
 */
import { createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';

import { withStreaming, type GenerateFunction } from '@lostgradient/operative';

import { createGeminiProvider, createGeminiProviderStream } from '../src/index.ts';
import { geminiClient, installFetch, servingScripts } from './generate-content-fake.ts';

const context = () => {
  const conversation = new Conversation();
  conversation.appendUserMessage('Go.');
  return { conversation, step: 0, toolbox: createToolbox([]) };
};

const rows = [
  { count: 'missing', input: 7, output: undefined, unstated: ['completion', 'total'] },
  { count: 'zero', input: 0, output: 0, unstated: undefined },
  { count: 'present', input: 7, output: 3, unstated: undefined },
] as const;

const reply = (input?: number, output?: number) => ({
  candidates: [{ content: { parts: [{ text: 'hi' }] }, finishReason: 'STOP' }],
  usageMetadata: { promptTokenCount: input, candidatesTokenCount: output },
});

const paths: ReadonlyArray<[string, (input?: number, output?: number) => GenerateFunction]> = [
  [
    'whole',
    (input, output) =>
      createGeminiProvider({
        model: 'gemini-2.5-flash',
        client: { models: { generateContent: async () => reply(input, output) } },
      }),
  ],
  [
    'streamed',
    (input, output) => {
      installFetch(servingScripts([{ rawChunks: [reply(input, output)] }]));
      return withStreaming(
        createGeminiProviderStream({ model: 'gemini-2.5-flash', client: geminiClient() }),
      );
    },
  ],
];

describe.each(paths)('a count the provider did not state: %s', (_path, provider) => {
  it.each(rows)('names it only when $count', async ({ input, output, unstated }) => {
    const { usage } = await provider(input, output)(context());
    expect(usage).toMatchObject({ prompt: input, completion: output ?? 0 });
    expect(usage?.unstated).toEqual(unstated as never);
    expect(Object.hasOwn(usage!, 'unstated')).toBe(unstated !== undefined);
  });
});
