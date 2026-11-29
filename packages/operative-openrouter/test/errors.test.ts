/** Error mapping (AC9): every failure is a ProviderError for openrouter, with a status where there is one. */
import { createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';

import {
  ProviderContractError,
  ProviderError,
  type GenerateContext,
} from '@lostgradient/operative/provider-kit';

import { createOpenRouterProvider, createOpenRouterProviderStream } from '../src/index.ts';
import type {
  OpenRouterChatCompletion,
  OpenRouterChatCompletionChunk,
} from '../src/openrouter-types.ts';
import {
  createMockOpenRouterClient,
  createMockOpenRouterStreamingClient,
  statusError,
} from '../src/test/openrouter-mock-clients.ts';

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
    expect(error.message).toContain('custom tool call');
  });
});
