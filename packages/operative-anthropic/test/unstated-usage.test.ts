/**
 * COR-3232: a count the provider left out is named in `TokenUsage.unstated`; a stated one, zero
 * included, is not. Arguments cut off with the stream are never reported as unparseable.
 */
import { createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';

import { withStreaming, type GenerateFunction } from '@lostgradient/operative';
import { ToolCallParseError } from '@lostgradient/operative/provider-kit';

import {
  createAnthropicProvider,
  createAnthropicProviderStream,
  normalizeAnthropicStream,
} from '../src/index.ts';
import {
  sdkOver,
  servingScripts,
  textBlock,
  toolUse,
  type MessageScript,
} from './messages-fake.ts';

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

const message = { id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-sonnet-4-5' };

const events = (usage: object) => [
  { type: 'message_start', message: { ...message, content: [], usage } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: {} },
  { type: 'message_stop' },
];

const client = (script: MessageScript) => sdkOver(servingScripts([script]));

function script(input?: number, output?: number): MessageScript {
  const usage = { input_tokens: input, output_tokens: output };
  return {
    content: [textBlock('hi')],
    stopReason: 'end_turn',
    extra: { usage },
    rawEvents: events(usage),
  };
}

const paths: ReadonlyArray<[string, (input?: number, output?: number) => GenerateFunction]> = [
  [
    'whole',
    (input, output) =>
      createAnthropicProvider({
        model: 'claude-sonnet-4-5',
        client: client(script(input, output)),
      }),
  ],
  [
    'streamed',
    (input, output) =>
      withStreaming(
        createAnthropicProviderStream({
          model: 'claude-sonnet-4-5',
          client: client(script(input, output)),
        }),
      ),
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

describe('the stream normalizer', () => {
  it.each(rows)('names a count only when $count', async ({ input, output, unstated }) => {
    async function* stream() {
      yield* events({ input_tokens: input, output_tokens: output });
    }
    const reported: unknown[] = [];
    for await (const event of normalizeAnthropicStream(stream() as never)) {
      if (event.type === 'stream:usage') reported.push(event.usage.unstated);
      if (event.type === 'stream:complete') reported.push(event.state.usage?.unstated);
    }
    expect(reported).toEqual([unstated, unstated] as never);
  });
});

describe('the stream normalizer on a failed stream', () => {
  it.each(rows)('names a count only when $count', async ({ input, output, unstated }) => {
    async function* stream() {
      yield events({ input_tokens: input, output_tokens: output })[0];
      yield { type: 'error', error: { type: 'overloaded_error', message: 'Busy.' } };
    }
    let failure: unknown;
    for await (const event of normalizeAnthropicStream(stream() as never)) {
      if (event.type === 'stream:error') failure = event.error;
    }
    expect((failure as { usage?: { unstated?: unknown } }).usage?.unstated).toEqual(unstated);
  });
});

describe('tool arguments cut off with their stream', () => {
  it.each([
    { cut: 'with no terminal event', noTerminal: true, stopReason: undefined },
    {
      cut: 'inside a block that a stop reason follows',
      noTerminal: false,
      stopReason: 'max_tokens',
    },
  ])('are not reported as unparseable $cut', async ({ noTerminal, stopReason }) => {
    const generate = withStreaming(
      createAnthropicProviderStream({
        model: 'claude-sonnet-4-5',
        client: client({
          content: [toolUse('toolu_1', { note: 'keep' })],
          cutToolJson: true,
          noTerminal,
          stopReason,
        }),
      }),
    );
    const error = await generate(context()).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeDefined();
    expect(error).not.toBeInstanceOf(ToolCallParseError);
  });
});
