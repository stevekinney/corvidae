/**
 * COR-3232: a count the provider left out is named in `TokenUsage.unstated`; a stated one, zero
 * included, is not. Arguments cut off with the stream are never reported as unparseable.
 */
import { createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';

import { withStreaming, type GenerateFunction } from '@lostgradient/operative';
import { ToolCallParseError } from '@lostgradient/operative/provider-kit';

import { createOpenRouterProvider, createOpenRouterProviderStream } from '../src/index.ts';
import { servingScripts, type VendorScript } from './chat-completions-fake.ts';

const MODEL = 'anthropic/claude-sonnet-4.5';
const head = { id: 'gen-test', created: 1, model: MODEL };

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

function script(input?: number, output?: number): VendorScript {
  const usage = { prompt_tokens: input, completion_tokens: output };
  const message = { role: 'assistant', content: 'hi' };
  const chunk = (choices: unknown[]) => ({ ...head, object: 'chat.completion.chunk', choices });
  return {
    rawBody: {
      ...head,
      object: 'chat.completion',
      choices: [{ index: 0, finish_reason: 'stop', message }],
      usage,
    },
    rawEvents: [
      chunk([{ index: 0, delta: message }]),
      chunk([{ index: 0, delta: {}, finish_reason: 'stop' }]),
      { ...chunk([]), usage },
    ],
  };
}

const options = (response: VendorScript) => ({
  model: MODEL,
  apiKey: 'sk-or-test',
  fetch: servingScripts([response]),
});

const paths: ReadonlyArray<[string, (response: VendorScript) => GenerateFunction]> = [
  ['whole', (response) => createOpenRouterProvider(options(response))],
  ['streamed', (response) => withStreaming(createOpenRouterProviderStream(options(response)))],
];

describe.each(paths)('a count the provider did not state: %s', (_path, provider) => {
  it.each(rows)('names it only when $count', async ({ input, output, unstated }) => {
    const { usage } = await provider(script(input, output))(context());
    expect(usage).toMatchObject({ prompt: input, completion: output ?? 0 });
    expect(usage?.unstated).toEqual(unstated as never);
    expect(Object.hasOwn(usage!, 'unstated')).toBe(unstated !== undefined);
  });
});

describe('tool arguments cut off with their stream', () => {
  it('are not reported as unparseable', async () => {
    const calls = [{ id: 'call_1', name: 'prune', arguments: '{"olderThanDays":36' }];
    const generate = withStreaming(
      createOpenRouterProviderStream(options({ finish: undefined, calls })),
    );
    const error = await generate(context()).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeDefined();
    expect(error).not.toBeInstanceOf(ToolCallParseError);
  });
});
