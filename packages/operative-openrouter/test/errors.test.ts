/** Error mapping (AC9): every failure is a ProviderError for openrouter, with a status where there is one. */
import { createTool, createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';
import { z } from 'zod';

import { AgentRunError, createAgent, withStreaming } from '@lostgradient/operative';
import {
  ProviderContractError,
  ProviderError,
  type GenerateContext,
  type GenerateFunction,
} from '@lostgradient/operative/provider-kit';

import {
  createOpenRouterProvider,
  createOpenRouterProviderStream,
  isOpenRouterOutputLimitError,
  OpenRouterOutputLimitError,
} from '../src/index.ts';
import type {
  OpenRouterChatCompletion,
  OpenRouterChatCompletionChunk,
} from '../src/openrouter-types.ts';
import {
  createMockOpenRouterClient,
  createMockOpenRouterStreamingClient,
  statusError,
} from './openrouter-mock-clients.ts';

function context(): GenerateContext {
  const conversation = new Conversation();
  conversation.appendUserMessage('Hello');
  return { conversation, step: 0, toolbox: createToolbox([]) };
}

const streaming = { update: () => {}, messageId: 'message' };
const MODEL = 'anthropic/claude-sonnet-4.5';
const DATA_POLICY = 'No endpoints found matching your data policy (Zero data retention).';

async function failure(run: () => Promise<unknown>): Promise<ProviderError> {
  const error = await run().then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ProviderError);
  return error as ProviderError;
}

const cases = [
  { status: 401, retryable: false },
  { status: 402, retryable: false },
  { status: 429, retryable: true },
  { status: 400, retryable: false },
  { status: 503, retryable: true },
] as const;

describe('a failed request', () => {
  for (const { status, retryable } of cases) {
    it(`is a ProviderError with status ${status} and retryable ${retryable}, whole and streamed`, async () => {
      const whole = createOpenRouterProvider({
        model: MODEL,
        client: createMockOpenRouterClient([], [statusError(status, 'OpenRouter says no')]),
      });
      const streamed = createOpenRouterProviderStream({
        model: MODEL,
        client: createMockOpenRouterStreamingClient(
          [],
          [statusError(status, 'OpenRouter says no')],
        ),
      });

      const errors = [
        await failure(() => whole(context())),
        await failure(() => streamed({ ...context(), streaming })),
      ];

      for (const error of errors) {
        expect(error.provider).toBe('openrouter');
        expect(error.statusCode).toBe(status);
        expect(error.retryable).toBe(retryable);
        expect(error.message).toContain('OpenRouter says no');
      }
    });
  }

  for (const status of [404, 400]) {
    it(`keeps OpenRouter's message for a ${status} that says no endpoint satisfies the data policy`, async () => {
      const generate = createOpenRouterProvider({
        model: MODEL,
        client: createMockOpenRouterClient([], [statusError(status, DATA_POLICY)]),
      });

      const error = await failure(() => generate(context()));

      expect(error.provider).toBe('openrouter');
      expect(error.statusCode).toBe(status);
      expect(error.retryable).toBe(false);
      expect(error.message).toContain(DATA_POLICY);
    });
  }

  it("reads OpenRouter's message from the body when the SDK's own message is generic", async () => {
    const sdkError = Object.assign(new Error('400 status code (no body)'), {
      status: 400,
      error: { message: DATA_POLICY },
    });
    const generate = createOpenRouterProvider({
      model: MODEL,
      client: createMockOpenRouterClient([], [sdkError]),
    });

    const error = await failure(() => generate(context()));

    expect(error.message).toBe(`[provider:openrouter] ${DATA_POLICY}`);
  });

  it('is a ProviderError for openrouter even with no status, as for a dropped connection', async () => {
    const generate = createOpenRouterProvider({
      model: MODEL,
      client: createMockOpenRouterClient([], [new TypeError('fetch failed')]),
    });

    const error = await failure(() => generate(context()));

    expect(error.provider).toBe('openrouter');
    expect(error.statusCode).toBeUndefined();
    expect(error.retryable).toBe(false);
  });
});

describe('a failed request through the real SDK', () => {
  for (const status of [402, 404]) {
    it(`maps the SDK's ${status} error, keeping OpenRouter's message`, async () => {
      const message = status === 404 ? DATA_POLICY : 'Insufficient credits';
      const fetch = async () => Response.json({ error: { code: status, message } }, { status });

      const error = await failure(() =>
        createOpenRouterProvider({ model: MODEL, apiKey: 'sk-or-test', fetch })(context()),
      );

      expect(error.provider).toBe('openrouter');
      expect(error.statusCode).toBe(status);
      expect(error.retryable).toBe(false);
      expect(error.message).toContain(message);
    });
  }
});

describe('an error inside a successful response', () => {
  it('is a ProviderError carrying the numeric code of the body', async () => {
    const body = {
      error: { code: 402, message: 'Insufficient credits' },
    } as OpenRouterChatCompletion;
    const generate = createOpenRouterProvider({
      model: MODEL,
      client: createMockOpenRouterClient([body]),
    });

    const error = await failure(() => generate(context()));

    expect(error.provider).toBe('openrouter');
    expect(error.statusCode).toBe(402);
    expect(error.retryable).toBe(false);
    expect(error.message).toContain('Insufficient credits');
  });

  it('is a ProviderError when a stream chunk carries an error', async () => {
    const chunks = [
      { choices: [{ delta: { content: 'partial' }, finish_reason: null }] },
      { error: { code: 429, message: 'Provider returned error' }, choices: [] },
    ] as OpenRouterChatCompletionChunk[];
    const generate = createOpenRouterProviderStream({
      model: MODEL,
      client: createMockOpenRouterStreamingClient([chunks]),
    });

    const error = await failure(() => generate({ ...context(), streaming }));

    expect(error.provider).toBe('openrouter');
    expect(error.statusCode).toBe(429);
    expect(error.retryable).toBe(true);
  });

  it('is a ProviderError when a stream fails after some chunks', async () => {
    const generate = createOpenRouterProviderStream({
      model: MODEL,
      client: createMockOpenRouterStreamingClient(
        [[{ choices: [{ delta: { content: 'partial' }, finish_reason: null }] }]],
        [statusError(502, 'Upstream disconnected')],
        { errorAfterEvents: 1 },
      ),
    });

    const error = await failure(() => generate({ ...context(), streaming }));

    expect(error.provider).toBe('openrouter');
    expect(error.statusCode).toBe(502);
    expect(error.retryable).toBe(true);
  });
});

describe('output the adapter cannot map', () => {
  it('is a ProviderContractError for openrouter, not for openai', async () => {
    const body = {
      choices: [{ message: { content: 'x', audio: { id: 'a' } }, finish_reason: 'stop' }],
    } as unknown as OpenRouterChatCompletion;
    const generate = createOpenRouterProvider({
      model: MODEL,
      client: createMockOpenRouterClient([body]),
    });

    const error = await failure(() => generate(context()));

    expect(error).toBeInstanceOf(ProviderContractError);
    expect(error.provider).toBe('openrouter');
  });

  it('is a ProviderContractError for openrouter on a stream that carries a function call', async () => {
    const chunks = [
      { choices: [{ delta: { function_call: { name: 'f' } }, finish_reason: null }] },
    ] as unknown as OpenRouterChatCompletionChunk[];
    const generate = createOpenRouterProviderStream({
      model: MODEL,
      client: createMockOpenRouterStreamingClient([chunks]),
    });

    const error = await failure(() => generate({ ...context(), streaming }));

    expect(error).toBeInstanceOf(ProviderContractError);
    expect(error.provider).toBe('openrouter');
  });

  it('is a ProviderError for openrouter when a tool call is a custom one', async () => {
    const body = {
      choices: [
        {
          message: {
            content: null,
            tool_calls: [{ id: 'c1', type: 'custom', custom: { name: 'n', input: 'i' } }],
          },
          finish_reason: 'tool_calls',
        },
      ],
    } as OpenRouterChatCompletion;
    const generate = createOpenRouterProvider({
      model: MODEL,
      client: createMockOpenRouterClient([body]),
    });

    const error = await failure(() => generate(context()));

    expect(error.provider).toBe('openrouter');
    expect(error).toMatchObject({ reason: 'unlisted-block', blockType: 'custom_tool_call' });
  });
});

/**
 * COR-3028: a response OpenRouter stops at the output-token limit, after an ordinary tool round,
 * through an agent and the real SDK over a fake `fetch`, as the Workshop run met it.
 */
describe('a response stopped at the output-token limit, through an agent', () => {
  type FunctionCall = {
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  };
  type Completion = {
    id: string;
    choices: Array<{
      message: { role: 'assistant'; content: string | null; tool_calls?: FunctionCall[] };
      finish_reason: string;
      native_finish_reason: string;
    }>;
    usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
  };
  const toolCall = (id: string, note: string): FunctionCall => ({
    id,
    type: 'function',
    function: { name: 'record_note', arguments: JSON.stringify({ note }) },
  });
  const toolRound: Completion = {
    id: 'gen-tool',
    choices: [
      {
        message: { role: 'assistant', content: null, tool_calls: [toolCall('call_1', 'first')] },
        finish_reason: 'tool_calls',
        native_finish_reason: 'tool_use',
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
  const stopped: Completion = {
    id: 'gen-stop',
    choices: [
      {
        message: { role: 'assistant', content: 'The handoff summary.' },
        finish_reason: 'stop',
        native_finish_reason: 'end_turn',
      },
    ],
    usage: { prompt_tokens: 20, completion_tokens: 6, total_tokens: 26 },
  };
  const capped: Completion = {
    id: 'gen-capped',
    choices: [
      {
        message: { role: 'assistant', content: null },
        finish_reason: 'length',
        native_finish_reason: 'max_tokens',
      },
    ],
    usage: { prompt_tokens: 20, completion_tokens: 12_000, total_tokens: 12_020 },
  };
  const cappedWithToolCall: Completion = {
    id: 'gen-capped-tool',
    choices: [
      {
        message: { role: 'assistant', content: null, tool_calls: [toolCall('call_2', 'second')] },
        finish_reason: 'length',
        native_finish_reason: 'max_tokens',
      },
    ],
    usage: { prompt_tokens: 20, completion_tokens: 12_000, total_tokens: 12_020 },
  };

  /** The completions as server-sent events, one chunk per choice field, as OpenRouter streams them. */
  function asEvents(completion: Completion): string {
    const [choice] = completion.choices;
    const { message } = choice!;
    const calls = message.tool_calls ?? [];
    const chunks: unknown[] = [];
    if (message.content) {
      chunks.push({
        id: completion.id,
        choices: [{ index: 0, delta: { content: message.content } }],
      });
    }
    calls.forEach((call, index) => {
      const half = Math.floor(call.function.arguments.length / 2);
      chunks.push({
        id: completion.id,
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index,
                  id: call.id,
                  type: 'function',
                  function: {
                    name: call.function.name,
                    arguments: call.function.arguments.slice(0, half),
                  },
                },
              ],
            },
          },
        ],
      });
      // A capped stream cuts the arguments off: the second half never arrives.
      if (choice!.finish_reason !== 'length') {
        chunks.push({
          id: completion.id,
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  { index, function: { arguments: call.function.arguments.slice(half) } },
                ],
              },
            },
          ],
        });
      }
    });
    chunks.push({
      id: completion.id,
      choices: [
        {
          index: 0,
          delta: {},
          finish_reason: choice!.finish_reason,
          native_finish_reason: choice!.native_finish_reason,
        },
      ],
      usage: completion.usage,
    });
    return `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('')}data: [DONE]\n\n`;
  }

  /** A fetch that answers each request with the next completion, whole or as a stream. */
  function serving(completions: readonly Completion[]) {
    const queue = [...completions];
    return async (_input: unknown, init?: { body?: unknown }) => {
      const completion = queue.shift();
      if (completion === undefined) throw new Error('the fake fetch ran out of completions');
      const body = JSON.parse(String(init?.body)) as { stream?: boolean };
      if (body.stream !== true) return Response.json(completion);
      return new Response(asEvents(completion), {
        headers: { 'content-type': 'text/event-stream' },
      });
    };
  }

  const modes: Array<{
    name: string;
    provider: (fetch: ReturnType<typeof serving>) => GenerateFunction;
  }> = [
    {
      name: 'whole',
      provider: (fetch) => createOpenRouterProvider({ model: MODEL, apiKey: 'sk-or-test', fetch }),
    },
    {
      name: 'streamed',
      provider: (fetch) =>
        withStreaming(
          createOpenRouterProviderStream({ model: MODEL, apiKey: 'sk-or-test', fetch }),
        ),
    },
  ];

  async function runAgent(generate: GenerateFunction) {
    const notes: string[] = [];
    const recordNote = createTool({
      name: 'record_note',
      description: 'Records a note',
      input: z.object({ note: z.string() }),
      execute: async ({ note }) => {
        notes.push(note);
        return 'noted';
      },
    });
    const agent = createAgent({ generate, tools: { record_note: recordNote } });
    const result = await agent.run('Write the handoff.').result();
    return { result, notes };
  }

  for (const { name, provider } of modes) {
    it(`finishes with the stop's summary after a tool round, ${name}`, async () => {
      const { result, notes } = await runAgent(provider(serving([toolRound, stopped])));

      expect(result.finishReason).toBe('stop-condition');
      expect(result.content).toBe('The handoff summary.');
      expect(notes).toEqual(['first']);
    });

    it(`fails with a typed output-limit error when the final response is capped, ${name}`, async () => {
      const { result, notes } = await runAgent(provider(serving([toolRound, capped])));

      expect(result.finishReason).toBe('error');
      // The run's error is Operative's AgentRunError, holding the provider's as its `cause`.
      expect(result.error).toBeInstanceOf(AgentRunError);
      const error = (result.error as AgentRunError).cause;
      expect(error).toBeInstanceOf(OpenRouterOutputLimitError);
      expect(isOpenRouterOutputLimitError(error)).toBe(true);
      if (!isOpenRouterOutputLimitError(error)) return;
      expect(error.provider).toBe('openrouter');
      expect(error.retryable).toBe(false);
      expect(error.nativeFinishReason).toBe('max_tokens');
      expect(error.usage).toMatchObject({ completion: 12_000 });
      // The discarded response's tokens still count toward the run, beside the tool round's.
      expect(result.usage.completion).toBe(5 + 12_000);
      expect(notes).toEqual(['first']);
    });

    it(`never executes a tool call from a capped response, ${name}`, async () => {
      const { result, notes } = await runAgent(provider(serving([toolRound, cappedWithToolCall])));

      expect(notes).toEqual(['first']);
      expect(result.finishReason).toBe('error');
      expect(isOpenRouterOutputLimitError((result.error as AgentRunError).cause)).toBe(true);
    });
  }
});
