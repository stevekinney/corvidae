/**
 * COR-3232: a count the provider left out is named in `TokenUsage.unstated`; a stated one, zero
 * included, is not. Arguments cut off with the stream are never reported as unparseable.
 */
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';

import { withStreaming, type GenerateFunction } from '@lostgradient/operative';
import { ToolCallParseError } from '@lostgradient/operative/provider-kit';
import { createToolbox } from 'armorer';

import {
  createOpenAIProvider,
  createOpenAIProviderStream,
  createOpenAIResponsesProvider,
  createOpenAIResponsesProviderStream,
  normalizeOpenAIStream,
} from '../src/index.ts';
import { sdkOver, servingScripts, type VendorScript } from './chat-completions-fake.ts';
import { createResponsesFake, type ResponsesScript } from './responses-fake.ts';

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

const head = { id: 'chatcmpl-test', created: 1, model: 'gpt-4o' };

function chat(usage: object): VendorScript {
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

function response(usage: object): ResponsesScript {
  const body = {
    id: 'resp_test',
    object: 'response',
    status: 'completed',
    model: 'gpt-4o',
    output: [
      {
        type: 'message',
        id: 'msg_test',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: 'hi', annotations: [] }],
      },
    ],
    usage,
  };
  return {
    rawBody: body,
    rawEvents: [
      {
        event: 'response.completed',
        data: { type: 'response.completed', sequence_number: 1, response: body },
      },
    ],
  };
}

const chatClient = (script: VendorScript) => sdkOver(servingScripts([script]));
const responsesClient = (script: ResponsesScript) => createResponsesFake([script]).sdk();

const paths: ReadonlyArray<[string, (input?: number, output?: number) => GenerateFunction]> = [
  [
    'Chat Completions, whole',
    (input, output) =>
      createOpenAIProvider({
        model: 'gpt-4o',
        client: chatClient(chat({ prompt_tokens: input, completion_tokens: output })),
      }),
  ],
  [
    'Chat Completions, streamed',
    (input, output) =>
      withStreaming(
        createOpenAIProviderStream({
          model: 'gpt-4o',
          client: chatClient(chat({ prompt_tokens: input, completion_tokens: output })),
        }),
      ),
  ],
  [
    'Responses, whole',
    (input, output) =>
      createOpenAIResponsesProvider({
        model: 'gpt-4o',
        client: responsesClient(response({ input_tokens: input, output_tokens: output })),
      }),
  ],
  [
    'Responses, streamed',
    (input, output) =>
      withStreaming(
        createOpenAIResponsesProviderStream({
          model: 'gpt-4o',
          client: responsesClient(response({ input_tokens: input, output_tokens: output })),
        }),
      ),
  ],
];

describe.each(paths)('a count the provider did not state: %s', (_path, provider) => {
  it.each(rows)('names it only when $count', async ({ input, output, unstated }) => {
    const { usage } = await provider(input, output)(context());
    expect(usage).toMatchObject({ prompt: input, completion: output ?? 0 });
    expect(usage?.unstated as readonly string[] | undefined).toEqual(unstated as never);
    expect(Object.hasOwn(usage!, 'unstated')).toBe(unstated !== undefined);
  });
});

describe('the Chat Completions stream normalizer', () => {
  it.each(rows)('names a count only when $count', async ({ input, output, unstated }) => {
    async function* chunks() {
      yield {
        ...head,
        object: 'chat.completion.chunk' as const,
        choices: [],
        usage: { prompt_tokens: input, completion_tokens: output },
      };
    }
    const reported: unknown[] = [];
    for await (const event of normalizeOpenAIStream(chunks() as never)) {
      if (event.type === 'stream:usage') reported.push(event.usage.unstated);
      if (event.type === 'stream:complete') reported.push(event.state.usage?.unstated);
    }
    // The usage event, then the accumulated state the stream completes with.
    expect(reported).toEqual([unstated, unstated] as never);
  });
});

describe('the Chat Completions stream normalizer on a failed stream', () => {
  it.each(rows)('names a count only when $count', async ({ input, output, unstated }) => {
    async function* chunks() {
      const usage = { prompt_tokens: input, completion_tokens: output };
      yield { ...head, object: 'chat.completion.chunk' as const, choices: [], usage };
      yield { error: { message: 'Busy.', code: 503 } };
    }
    let failure: unknown;
    for await (const event of normalizeOpenAIStream(chunks() as never)) {
      if (event.type === 'stream:error') failure = event.error;
    }
    expect((failure as { usage?: { unstated?: unknown } }).usage?.unstated).toEqual(
      unstated as never,
    );
  });
});

describe('tool arguments cut off with their stream', () => {
  const calls = [{ id: 'call_1', name: 'prune', arguments: '{"olderThanDays":36' }];
  const cut: ReadonlyArray<[string, () => GenerateFunction]> = [
    [
      'Chat Completions',
      () =>
        withStreaming(
          createOpenAIProviderStream({
            model: 'gpt-4o',
            client: chatClient({ finish: undefined, calls }),
          }),
        ),
    ],
    [
      'Responses',
      () =>
        withStreaming(
          createOpenAIResponsesProviderStream({
            model: 'gpt-4o',
            client: responsesClient({ calls, omitTerminal: true }),
          }),
        ),
    ],
  ];

  it.each(cut)('are not reported as unparseable by %s', async (_path, provider) => {
    const error = await provider()(context()).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeDefined();
    expect(error).not.toBeInstanceOf(ToolCallParseError);
  });
});
