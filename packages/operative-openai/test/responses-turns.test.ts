/**
 * COR-3125: the Responses provider's request, turns, reasoning replay, endings, usage, streaming
 * and malformed streams, over the real `openai` SDK on a fake Responses endpoint (or, where a test
 * reads what the SDK is handed, an injected client).
 */
import { createTool, createToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation, OPENAI_RESPONSES_REASONING_METADATA_KEY } from 'conversationalist';
import type OpenAI from 'openai';
import { z } from 'zod';

import { createAgent, withStreaming } from '@lostgradient/operative';
import type {
  GenerateContext,
  GenerateFunction,
  GenerateResponse,
  StreamingHandle,
} from '@lostgradient/operative/provider-kit';
import {
  isProviderContractError,
  ProviderError,
  ProviderStopError,
  ToolCallParseError,
} from '@lostgradient/operative/provider-kit';

import { isOpenAIOutputLimitError } from '../src/openai-errors.ts';
import type { OpenAIResponsesProviderOptions } from '../src/openai-responses-types.ts';
import {
  createOpenAIResponsesProvider,
  createOpenAIResponsesProviderStream,
} from '../src/openai-responses.ts';
import { createResponsesFake, failureResponse, type ResponsesScript } from './responses-fake.ts';

type Options = Omit<OpenAIResponsesProviderOptions, 'client' | 'model'> & { model?: string };
type Mode = 'whole' | 'streamed';
const MODES: readonly Mode[] = ['whole', 'streamed'];

const USAGE = { prompt: 10, completion: 5, total: 15 };
const REASONING = { id: 'rs_1', encrypted: 'enc-one', summary: ['Weighed it.'] };

const lookup = createTool({
  name: 'lookup',
  description: 'Looks something up',
  input: z.object({ q: z.string().optional() }),
  execute: async ({ q }) => `found ${q ?? 'nothing'}`,
});

function handle(): StreamingHandle & { readonly log: unknown[]; readonly updates: string[] } {
  const log: unknown[] = [];
  const updates: string[] = [];
  return {
    log,
    updates,
    messageId: 'm',
    update: (content) => updates.push(content),
    report: (event) => log.push(event),
    reportPart: (event) => log.push(event),
  };
}

function context(conversation = new Conversation(), extra: Partial<GenerateContext> = {}) {
  if (conversation.getMessages().length === 0) conversation.appendUserMessage('Hi');
  return { conversation, step: 0, toolbox: createToolbox([lookup]), ...extra };
}

/** One provider call in either mode, over an SDK client. */
function call(
  mode: Mode,
  client: unknown,
  options: Options = {},
  generateContext: GenerateContext = context(),
): Promise<GenerateResponse> {
  const settings = { model: 'gpt-4o', client, ...options } as never;
  if (mode === 'whole') return createOpenAIResponsesProvider(settings)(generateContext);
  return createOpenAIResponsesProviderStream(settings)({ ...generateContext, streaming: handle() });
}

function agentOver(mode: Mode, client: OpenAI, options: Options = {}) {
  const settings = { model: 'gpt-4o', client, ...options } as never;
  const generate: GenerateFunction =
    mode === 'whole'
      ? createOpenAIResponsesProvider(settings)
      : withStreaming(createOpenAIResponsesProviderStream(settings));
  return createAgent({ generate, tools: { lookup } });
}

async function failure(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await promise;
  } catch (error) {
    return error as Record<string, unknown>;
  }
  throw new Error('expected the call to fail');
}

const call_ = (id: string, note = '') => ({
  id,
  name: 'lookup',
  arguments: JSON.stringify({ q: note }),
});

describe('the request (AC3)', () => {
  for (const mode of MODES) {
    it(`builds the Responses body, ${mode}`, async () => {
      const fake = createResponsesFake([{ text: 'ok', usage: USAGE }]);
      const conversation = new Conversation();
      conversation.appendSystemMessage('Be brief.');
      conversation.appendUserMessage('Hi');
      conversation.appendMessages({ role: 'developer', content: 'Use tools.' });

      const response = await call(
        mode,
        fake.sdk(),
        {
          model: 'o3',
          effort: 'max',
          maximumTokens: 50,
          temperature: 0.3,
          topP: 0.9,
          requestMetadata: { run: 'a' },
          stopSequences: ['STOP'],
          toolChoice: { tool: 'lookup' },
          responseFormat: { type: 'json_schema', name: 'answer', schema: { type: 'object' } },
        },
        context(conversation),
      );

      const body = fake.requests[0]!.body;
      expect(body['model']).toBe('o3');
      expect(body['input']).toEqual([
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hi' }] },
      ]);
      expect(body['instructions']).toBe('Be brief.\n\nUse tools.');
      expect(
        (body['tools'] as Array<{ type: string; name: string }>).map((t) => [t.type, t.name]),
      ).toEqual([['function', 'lookup']]);
      expect(body['store']).toBe(false);
      expect(body['include']).toEqual(['reasoning.encrypted_content']);
      expect(body['max_output_tokens']).toBe(50);
      expect(body['temperature']).toBe(0.3);
      expect(body['top_p']).toBe(0.9);
      expect(body['metadata']).toEqual({ run: 'a' });
      expect(body['reasoning']).toEqual({ effort: 'high' });
      expect(body['tool_choice']).toEqual({ type: 'function', name: 'lookup' });
      expect(body['text']).toEqual({
        format: { type: 'json_schema', name: 'answer', schema: { type: 'object' }, strict: false },
      });
      expect(body['stream']).toBe(mode === 'streamed' ? true : undefined);
      expect(body).not.toHaveProperty('previous_response_id');
      expect(body).not.toHaveProperty('stop');
      expect(body).not.toHaveProperty('stopSequences');
      expect(response.metadata?.['droppedParameters']).toEqual(['stopSequences']);
      expect(response.metadata?.['effectiveModel']).toBe('o3');
      expect(response.metadata?.['effectiveEffort']).toBe('high');
    });

    it(`sends json_object as text.format, and no dropped parameter when none was set, ${mode}`, async () => {
      const fake = createResponsesFake([{ text: '{}' }]);
      const response = await call(mode, fake.sdk(), { responseFormat: { type: 'json' } });
      expect(fake.requests[0]!.body['text']).toEqual({ format: { type: 'json_object' } });
      expect(response.metadata).not.toHaveProperty('droppedParameters');
      expect(fake.requests[0]!.body).not.toHaveProperty('instructions');
      expect(fake.requests[0]!.body).not.toHaveProperty('reasoning');
    });

    it(`puts the abort signal in the request options, never the body, ${mode}`, async () => {
      const seen: Array<{ params: Record<string, unknown>; options: { signal?: AbortSignal } }> =
        [];
      const events = [
        { type: 'response.completed', response: { id: 'r', status: 'completed', output: [] } },
      ];
      const client = {
        responses: {
          create(params: Record<string, unknown>, options: { signal?: AbortSignal }) {
            seen.push({ params, options });
            return mode === 'whole'
              ? Promise.resolve(events[0]!.response)
              : (async function* () {
                  yield* events;
                })();
          },
        },
      };
      const controller = new AbortController();

      await call(mode, client, {}, context(undefined, { signal: controller.signal }));

      expect(seen[0]!.options.signal).toBe(controller.signal);
      expect(JSON.stringify(seen[0]!.params)).not.toContain('signal');
    });
  }
});

describe('turns through createAgent (AC4)', () => {
  for (const mode of MODES) {
    it(`runs a tool-calling turn, ${mode}`, async () => {
      const fake = createResponsesFake([
        { calls: [call_('call_1', 'weather')], usage: USAGE },
        { text: 'It is sunny.', usage: USAGE },
      ]);

      const result = await agentOver(mode, fake.sdk()).run('Weather?').result();

      expect(result.finishReason).toBe('stop-condition');
      expect(result.usage.total).toBe(30);
      const second = fake.requests[1]!.body['input'] as Array<Record<string, unknown>>;
      expect(second.slice(1)).toEqual([
        {
          type: 'function_call',
          call_id: 'call_1',
          name: 'lookup',
          arguments: '{"q":"weather"}',
        },
        {
          type: 'function_call_output',
          call_id: 'call_1',
          output: expect.stringContaining('found weather'),
        },
      ]);
    });

    it(`runs two tool rounds, one with parallel calls, ${mode}`, async () => {
      const fake = createResponsesFake([
        { calls: [call_('call_a', 'a'), call_('call_b', 'b')], usage: USAGE },
        { calls: [call_('call_c', 'c')], usage: USAGE },
        { text: 'Done.', usage: USAGE },
      ]);

      const result = await agentOver(mode, fake.sdk()).run('Go').result();

      expect(result.finishReason).toBe('stop-condition');
      const third = fake.requests[2]!.body['input'] as Array<Record<string, unknown>>;
      const shape = third.map((item) => [item['type'], item['call_id']]);
      expect(shape).toEqual([
        ['message', undefined],
        ['function_call', 'call_a'],
        ['function_call', 'call_b'],
        ['function_call_output', 'call_a'],
        ['function_call_output', 'call_b'],
        ['function_call', 'call_c'],
        ['function_call_output', 'call_c'],
      ]);
    });

    it(`runs a reasoning-model turn with the effort sent, ${mode}`, async () => {
      const fake = createResponsesFake([
        { reasoning: [REASONING], calls: [call_('call_1')], usage: USAGE },
        { text: 'Done.', usage: USAGE },
      ]);

      const result = await agentOver(mode, fake.sdk(), { model: 'o3', effort: 'medium' })
        .run('Go')
        .result();

      expect(result.finishReason).toBe('stop-condition');
      for (const request of fake.requests) {
        expect(request.body['reasoning']).toEqual({ effort: 'medium' });
      }
    });
  }
});

describe('reasoning replay (AC5)', () => {
  const kept = (encrypted: string, summary: unknown[] = []) => ({
    type: 'reasoning',
    summary,
    encrypted_content: encrypted,
  });

  for (const mode of MODES) {
    it(`sends a reasoning item beside a call with no text directly before the call, ${mode}`, async () => {
      const fake = createResponsesFake([
        { reasoning: [REASONING], calls: [call_('call_1')], usage: USAGE },
        { text: 'Done.', usage: USAGE },
      ]);

      await agentOver(mode, fake.sdk()).run('Go').result();

      const second = fake.requests[1]!.body['input'] as Array<Record<string, unknown>>;
      expect(second.map((item) => item['type'])).toEqual([
        'message',
        'reasoning',
        'function_call',
        'function_call_output',
      ]);
      expect(second[1]).toEqual(kept('enc-one', [{ type: 'summary_text', text: 'Weighed it.' }]));
      expect(second[1]).not.toHaveProperty('id');
    });

    it(`sends a reasoning item beside text, ahead of that text, ${mode}`, async () => {
      const fake = createResponsesFake([
        { reasoning: [REASONING], text: 'Checking.', calls: [call_('call_1')], usage: USAGE },
        { text: 'Done.', usage: USAGE },
      ]);

      await agentOver(mode, fake.sdk()).run('Go').result();

      const second = fake.requests[1]!.body['input'] as Array<Record<string, unknown>>;
      expect(second.map((item) => item['type'])).toEqual([
        'message',
        'reasoning',
        'message',
        'function_call',
        'function_call_output',
      ]);
      expect(second[1]!['encrypted_content']).toBe('enc-one');
      expect(second[2]).toEqual({ type: 'message', role: 'assistant', content: 'Checking.' });
    });

    it(`sends both items of a response with two reasoning items, in order, ${mode}`, async () => {
      const fake = createResponsesFake([
        {
          reasoning: [REASONING, { id: 'rs_2', encrypted: 'enc-two' }],
          calls: [call_('call_1')],
          usage: USAGE,
        },
        { text: 'Done.', usage: USAGE },
      ]);

      await agentOver(mode, fake.sdk()).run('Go').result();

      const second = fake.requests[1]!.body['input'] as Array<Record<string, unknown>>;
      expect(second.map((item) => item['type'])).toEqual([
        'message',
        'reasoning',
        'reasoning',
        'function_call',
        'function_call_output',
      ]);
      expect([second[1]!['encrypted_content'], second[2]!['encrypted_content']]).toEqual([
        'enc-one',
        'enc-two',
      ]);
    });
  }

  it('keeps one item as an object and several as an array under the key', async () => {
    const fake = createResponsesFake([
      { reasoning: [REASONING] },
      { reasoning: [REASONING, { encrypted: 'enc-two' }] },
    ]);
    const one = await call('whole', fake.sdk());
    const two = await call('whole', fake.sdk(), {}, context());
    expect(Array.isArray(one.metadata?.[OPENAI_RESPONSES_REASONING_METADATA_KEY])).toBe(false);
    expect(two.metadata?.[OPENAI_RESPONSES_REASONING_METADATA_KEY]).toHaveLength(2);
  });
});

describe('how each response ends (AC6)', () => {
  for (const mode of MODES) {
    const run = (script: ResponsesScript, options: Options = {}) => {
      const fake = createResponsesFake([script]);
      return call(mode, fake.sdk(), options);
    };

    it(`returns a completed response with its effective model and effort, ${mode}`, async () => {
      const response = await run({ text: 'Hello.', usage: USAGE }, { model: 'o3', effort: 'low' });
      expect(response.content).toBe('Hello.');
      expect(response.parts).toEqual([{ type: 'text', text: 'Hello.' }]);
      expect(response.usage).toEqual(USAGE);
      expect(response.metadata?.['effectiveModel']).toBe('o3');
      expect(response.metadata?.['effectiveEffort']).toBe('low');
    });

    it(`fails an output-limit stop with the response id, ${mode}`, async () => {
      const error = await failure(
        run({
          status: 'incomplete',
          incompleteReason: 'max_output_tokens',
          text: 'cut',
          usage: USAGE,
        }),
      );
      expect(isOpenAIOutputLimitError(error)).toBe(true);
      expect(error).toMatchObject({ responseId: 'resp_test', provider: 'openai', usage: USAGE });
    });

    it(`fails a content filter stop, ${mode}`, async () => {
      const error = await failure(
        run({ status: 'incomplete', incompleteReason: 'content_filter', usage: USAGE }),
      );
      expect(error).toBeInstanceOf(ProviderStopError);
      expect(error).toMatchObject({ stop: 'content-filter', provider: 'openai', usage: USAGE });
    });

    it(`fails any other incomplete reason as unrecognized, keeping the raw value, ${mode}`, async () => {
      const error = await failure(
        run({ status: 'incomplete', incompleteReason: 'steered', usage: USAGE }),
      );
      expect(error).toMatchObject({ stop: 'unrecognized', rawStop: 'steered', usage: USAGE });
    });

    it(`fails any other final status as unrecognized, keeping the raw value, ${mode}`, async () => {
      const error = await failure(run({ status: 'cancelled', usage: USAGE }));
      expect(error).toMatchObject({ stop: 'unrecognized', rawStop: 'cancelled', usage: USAGE });
    });

    it(`fails a refusal with no text, naming the refusal, ${mode}`, async () => {
      const error = await failure(run({ refusal: 'No.', usage: USAGE }));
      expect(error).toMatchObject({ stop: 'refusal', provider: 'openai', usage: USAGE });
      expect(String(error['message'])).toContain('No.');
    });

    it(`returns the text of a refusal beside text, with the refusal in metadata, ${mode}`, async () => {
      const response = await run({ text: 'Partly.', refusal: 'But not that.' });
      expect(response.content).toBe('Partly.');
      expect(response.metadata?.['refusal']).toBe('But not that.');
    });

    it(`fails a failed response with its code as the raw stop and its message as detail, ${mode}`, async () => {
      const error = await failure(
        run({
          status: 'failed',
          failure: { code: 'server_error', message: 'It broke.' },
          usage: USAGE,
        }),
      );
      expect(error).toMatchObject({
        stop: 'provider-error',
        rawStop: 'server_error',
        detail: 'It broke.',
        usage: USAGE,
      });
    });

    it(`fails arguments that are not JSON as a ToolCallParseError, ${mode}`, async () => {
      const error = await failure(
        run({ calls: [{ id: 'call_1', name: 'lookup', arguments: '{"q": oops}' }], usage: USAGE }),
      );
      expect(error).toBeInstanceOf(ToolCallParseError);
      expect(error).toMatchObject({ toolName: 'lookup', toolCallId: 'call_1', usage: USAGE });
    });

    it(`fails any other output item as an unlisted block naming its type, ${mode}`, async () => {
      const error = await failure(
        run({
          text: 'x',
          otherItems: [{ type: 'web_search_call', id: 'ws_1', status: 'completed' }],
          usage: USAGE,
        }),
      );
      expect(isProviderContractError(error)).toBe(true);
      expect(error).toMatchObject({
        reason: 'unlisted-block',
        blockType: 'web_search_call',
        provider: 'openai',
        usage: USAGE,
      });
    });

    it(`fails an HTTP failure as a ProviderError with the status, ${mode}`, async () => {
      const fake = createResponsesFake([
        () => failureResponse(500, { error: { message: 'Server on fire', code: 'server_error' } }),
      ]);
      const error = await failure(call(mode, fake.sdk()));
      expect(error).toBeInstanceOf(ProviderError);
      expect(error).toMatchObject({ provider: 'openai', statusCode: 500, retryable: true });
    });

    it(`fails a network failure as a ProviderError, ${mode}`, async () => {
      const client = {
        responses: {
          create: () => {
            throw new TypeError('fetch failed');
          },
        },
      };
      const error = await failure(call(mode, client));
      expect(error).toBeInstanceOf(ProviderError);
      expect(error['statusCode']).toBeUndefined();
    });
  }
});

describe('usage (AC7)', () => {
  const wire = (usage: unknown): ResponsesScript => ({
    rawBody: {
      id: 'r',
      status: 'completed',
      output: [
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'x', annotations: [] }],
        },
      ],
      usage,
    },
  });

  it('subtracts cached tokens from the prompt, and reports them as cache reads', async () => {
    const fake = createResponsesFake([
      wire({
        input_tokens: 100,
        input_tokens_details: { cached_tokens: 40 },
        output_tokens: 7,
        total_tokens: 107,
      }),
    ]);
    const response = await call('whole', fake.sdk());
    expect(response.usage).toEqual({ prompt: 60, completion: 7, total: 107, cacheReadTokens: 40 });
    expect(response.usage).not.toHaveProperty('cacheCreationTokens');
  });

  it('never reports a negative prompt', async () => {
    const fake = createResponsesFake([
      wire({
        input_tokens: 10,
        input_tokens_details: { cached_tokens: 50 },
        output_tokens: 1,
        total_tokens: 11,
      }),
    ]);
    const response = await call('whole', fake.sdk());
    expect(response.usage?.prompt).toBe(0);
  });

  it('leaves cacheReadTokens unset when the API reports no cached count', async () => {
    const fake = createResponsesFake([
      wire({ input_tokens: 10, output_tokens: 1, total_tokens: 11 }),
    ]);
    const response = await call('whole', fake.sdk());
    expect(response.usage).toEqual({ prompt: 10, completion: 1, total: 11 });
  });

  it('does not map cache_write_tokens', async () => {
    const fake = createResponsesFake([
      wire({
        input_tokens: 10,
        input_tokens_details: { cached_tokens: 0, cache_write_tokens: 4 },
        output_tokens: 1,
        total_tokens: 11,
      }),
    ]);
    const response = await call('whole', fake.sdk());
    expect(response.usage).not.toHaveProperty('cacheCreationTokens');
  });
});

describe('streaming (AC8)', () => {
  it('reports text as a part: start, deltas, then complete', async () => {
    const fake = createResponsesFake([{ text: 'Hello there', usage: USAGE }]);
    const streaming = handle();
    const response = await createOpenAIResponsesProviderStream({
      model: 'gpt-4o',
      client: fake.sdk(),
    })({ ...context(), streaming });

    expect(streaming.log.map((event) => (event as { type: string }).type)).toEqual([
      'start',
      'delta',
      'delta',
      'complete',
    ]);
    expect(streaming.log.at(-1)).toEqual({
      type: 'complete',
      partIndex: 0,
      part: { type: 'text', text: 'Hello there' },
    });
    expect(response.content).toBe('Hello there');
  });

  it('reports the accumulated text through update when there is no part channel', async () => {
    const fake = createResponsesFake([{ text: 'Hello there' }]);
    const updates: string[] = [];
    await createOpenAIResponsesProviderStream({ model: 'gpt-4o', client: fake.sdk() })({
      ...context(),
      streaming: { messageId: 'm', update: (content) => updates.push(content) },
    });
    expect(updates.at(-1)).toBe('Hello there');
    expect(updates.length).toBeGreaterThan(1);
  });

  it('announces a function call by its call_id once named, then its arguments so far', async () => {
    const fake = createResponsesFake([
      { calls: [{ id: 'call_9', name: 'lookup', arguments: '{"q":"abcd"}' }] },
    ]);
    const streaming = handle();
    await createOpenAIResponsesProviderStream({ model: 'gpt-4o', client: fake.sdk() })({
      ...context(),
      streaming,
    });
    expect(streaming.log).toEqual([
      { type: 'stream:tool-call-start', toolName: 'lookup', blockId: 'call_9' },
      {
        type: 'stream:tool-call-delta',
        toolName: 'lookup',
        blockId: 'call_9',
        partialArguments: '{"q":"',
      },
      {
        type: 'stream:tool-call-delta',
        toolName: 'lookup',
        blockId: 'call_9',
        partialArguments: '{"q":"abcd"}',
      },
    ]);
  });

  it('takes output items from the done events in output_index order', async () => {
    const fake = createResponsesFake([
      {
        rawEvents: [
          {
            event: 'response.output_item.done',
            data: {
              type: 'response.output_item.done',
              output_index: 1,
              item: { type: 'function_call', call_id: 'call_2', name: 'lookup', arguments: '{}' },
            },
          },
          {
            event: 'response.output_item.done',
            data: {
              type: 'response.output_item.done',
              output_index: 0,
              item: { type: 'function_call', call_id: 'call_1', name: 'lookup', arguments: '{}' },
            },
          },
          {
            event: 'response.completed',
            data: {
              type: 'response.completed',
              response: { id: 'r', status: 'completed', output: [] },
            },
          },
        ],
      },
    ]);
    const response = await call('streamed', fake.sdk());
    expect(response.toolCalls.map((toolCall) => toolCall.id)).toEqual(['call_1', 'call_2']);
  });

  it('falls back to the final response output when no item arrived as done', async () => {
    const fake = createResponsesFake([
      { text: 'From the end.', calls: [call_('call_1')], omitItemDone: true, usage: USAGE },
    ]);
    const response = await call('streamed', fake.sdk());
    expect(response.content).toBe('From the end.');
    expect(response.toolCalls.map((toolCall) => toolCall.id)).toEqual(['call_1']);
  });

  it('keeps the items sent as done when the final response lists none', async () => {
    const fake = createResponsesFake([
      { text: 'Streamed.', calls: [call_('call_1')], emptyTerminalOutput: true, usage: USAGE },
    ]);
    const response = await call('streamed', fake.sdk());
    expect(response.content).toBe('Streamed.');
    expect(response.toolCalls).toHaveLength(1);
  });

  it('returns the same result streamed as whole for one script', async () => {
    const script: ResponsesScript = {
      reasoning: [REASONING],
      text: 'Checking.',
      calls: [call_('call_1', 'x')],
      usage: { ...USAGE, cached: 3 },
    };
    const whole = await call('whole', createResponsesFake([script]).sdk(), {
      model: 'o3',
      effort: 'low',
    });
    const streamed = await call('streamed', createResponsesFake([script]).sdk(), {
      model: 'o3',
      effort: 'low',
    });
    expect(streamed).toEqual(whole);
  });

  it('stops reading at an aborted signal and returns what arrived, with no stop check', async () => {
    const controller = new AbortController();
    const client = {
      responses: {
        create: () =>
          (async function* () {
            yield { type: 'response.output_text.delta', delta: 'Half an ans' };
            controller.abort();
            yield { type: 'response.output_text.delta', delta: 'wer.' };
            yield {
              type: 'response.incomplete',
              response: {
                status: 'incomplete',
                incomplete_details: { reason: 'max_output_tokens' },
              },
            };
          })(),
      },
    };

    const response = await call(
      'streamed',
      client,
      {},
      context(undefined, { signal: controller.signal }),
    );

    expect(response.content).toBe('Half an ans');
    expect(response.toolCalls).toEqual([]);
  });
});

describe('a malformed stream (AC9)', () => {
  const event = (type: string, extra: Record<string, unknown> = {}) => ({
    event: type,
    data: { type, ...extra },
  });
  const completed = event('response.completed', {
    response: {
      id: 'r',
      status: 'completed',
      output: [],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    },
  });

  it('ignores an event type it does not know and completes the turn', async () => {
    const fake = createResponsesFake([
      {
        rawEvents: [
          event('response.future_event', { payload: 1 }),
          event('response.output_item.done', {
            output_index: 0,
            item: { type: 'message', content: [{ type: 'output_text', text: 'Fine.' }] },
          }),
          completed,
        ],
      },
    ]);
    const response = await call('streamed', fake.sdk());
    expect(response.content).toBe('Fine.');
  });

  it('fails a stream with no terminal event, and never runs the call it began', async () => {
    const ran: unknown[] = [];
    const watched = createTool({
      name: 'lookup',
      description: 'Looks something up',
      input: z.object({ q: z.string().optional() }),
      execute: async (input) => {
        ran.push(input);
        return 'x';
      },
    });
    const fake = createResponsesFake([{ calls: [call_('call_1')], omitTerminal: true }]);
    const agent = createAgent({
      generate: withStreaming(
        createOpenAIResponsesProviderStream({ model: 'gpt-4o', client: fake.sdk() }),
      ),
      tools: { lookup: watched },
    });

    const result = await agent.run('Go').result();

    expect(result.finishReason).toBe('error');
    const cause = (result.error as { cause?: unknown }).cause;
    expect(cause).toMatchObject({ stop: 'no-terminal-signal', toolCallCount: 1 });
    expect(ran).toEqual([]);
  });

  it('maps response.incomplete with the usage of that event', async () => {
    const fake = createResponsesFake([
      { status: 'incomplete', incompleteReason: 'max_output_tokens', text: 'cut', usage: USAGE },
    ]);
    const error = await failure(call('streamed', fake.sdk()));
    expect(isOpenAIOutputLimitError(error)).toBe(true);
    expect(error['usage']).toEqual(USAGE);
  });

  it('maps response.failed with its code and message', async () => {
    const fake = createResponsesFake([
      {
        status: 'failed',
        failure: { code: 'rate_limit_exceeded', message: 'Slow down.' },
        usage: USAGE,
      },
    ]);
    const error = await failure(call('streamed', fake.sdk()));
    expect(error).toMatchObject({
      stop: 'provider-error',
      rawStop: 'rate_limit_exceeded',
      detail: 'Slow down.',
    });
  });

  it('fails an error event the stream yielded as a ProviderError with its code and message', async () => {
    const fake = createResponsesFake([
      {
        rawEvents: [
          { data: { type: 'response.output_text.delta', delta: 'Partial' } },
          { data: { type: 'error', code: 'server_error', message: 'Exploded.', param: null } },
        ],
      },
    ]);
    const error = await failure(call('streamed', fake.sdk()));
    expect(error).toBeInstanceOf(ProviderError);
    expect(String(error['message'])).toContain('server_error');
    expect(String(error['message'])).toContain('Exploded.');
  });

  it('fails an error event the SDK threw as a ProviderError with its code and message', async () => {
    const fake = createResponsesFake([
      {
        rawEvents: [
          { event: 'error', data: { type: 'error', code: 'server_error', message: 'Exploded.' } },
        ],
      },
    ]);
    const error = await failure(call('streamed', fake.sdk()));
    expect(error).toBeInstanceOf(ProviderError);
    expect(String(error['message'])).toContain('server_error');
    expect(String(error['message'])).toContain('Exploded.');
  });
});
