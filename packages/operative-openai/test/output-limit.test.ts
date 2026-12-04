/**
 * A Chat Completions response stopped at the output-token limit (`finish_reason: "length"`), through
 * an agent and the real OpenAI SDK over a fake `fetch`, whole and streamed. The OpenRouter adapter
 * met it in a paid run that ended with an empty summary reported as success (COR-3028).
 */
import { createTool } from 'armorer';
import { describe, expect, it } from 'bun:test';
import OpenAI from 'openai';
import { z } from 'zod';

import { AgentRunError, createAgent, withStreaming } from '@lostgradient/operative';
import type { GenerateFunction } from '@lostgradient/operative/provider-kit';

import {
  createOpenAIProvider,
  createOpenAIProviderStream,
  isOpenAIOutputLimitError,
  OpenAIOutputLimitError,
} from '../src/index.ts';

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
  }>;
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
};

const toolCall = (id: string, note: string): FunctionCall => ({
  id,
  type: 'function',
  function: { name: 'record_note', arguments: JSON.stringify({ note }) },
});
const completion = (
  id: string,
  message: Completion['choices'][number]['message'],
  finishReason: string,
  completionTokens: number,
): Completion => ({
  id,
  choices: [{ message, finish_reason: finishReason }],
  usage: {
    prompt_tokens: 20,
    completion_tokens: completionTokens,
    total_tokens: 20 + completionTokens,
  },
});

const toolRound = completion(
  'chatcmpl-tool',
  { role: 'assistant', content: null, tool_calls: [toolCall('call_1', 'first')] },
  'tool_calls',
  5,
);
const stopped = completion(
  'chatcmpl-stop',
  { role: 'assistant', content: 'The handoff summary.' },
  'stop',
  6,
);
const capped = completion(
  'chatcmpl-capped',
  { role: 'assistant', content: 'The hand' },
  'length',
  12_000,
);
// Its arguments parse, so only the finish reason keeps the call from running.
const cappedWithToolCall = completion(
  'chatcmpl-capped-tool',
  { role: 'assistant', content: null, tool_calls: [toolCall('call_2', 'second')] },
  'length',
  12_000,
);

/**
 * The completion as server-sent events, as Chat Completions streams it: content, each tool call in
 * two argument halves, the finish reason, then usage alone in a trailing chunk with no choices.
 */
function asEvents(body: Completion): string {
  const [choice] = body.choices;
  const { message } = choice!;
  const chunk = (delta: object, finishReason: string | null = null) => ({
    id: body.id,
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  });
  const chunks: unknown[] = [chunk({ role: 'assistant' })];
  if (message.content) chunks.push(chunk({ content: message.content }));
  (message.tool_calls ?? []).forEach((call, index) => {
    const half = Math.floor(call.function.arguments.length / 2);
    chunks.push(
      chunk({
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
      }),
      chunk({
        tool_calls: [{ index, function: { arguments: call.function.arguments.slice(half) } }],
      }),
    );
  });
  chunks.push(chunk({}, choice!.finish_reason));
  chunks.push({ id: body.id, object: 'chat.completion.chunk', choices: [], usage: body.usage });
  return `${chunks.map((entry) => `data: ${JSON.stringify(entry)}\n\n`).join('')}data: [DONE]\n\n`;
}

/** A real OpenAI client whose fetch answers each request with the next completion, whole or streamed. */
function serving(completions: readonly Completion[]) {
  const queue = [...completions];
  const fetch = async (_input: unknown, init?: { body?: unknown }) => {
    const body = queue.shift();
    if (body === undefined) throw new Error('the fake fetch ran out of completions');
    const request = JSON.parse(String(init?.body)) as { stream?: boolean };
    if (request.stream !== true) return Response.json(body);
    return new Response(asEvents(body), { headers: { 'content-type': 'text/event-stream' } });
  };
  return new OpenAI({ apiKey: 'sk-test', fetch, maxRetries: 0 });
}

const modes: Array<{ name: string; provider: (client: OpenAI) => GenerateFunction }> = [
  { name: 'whole', provider: (client) => createOpenAIProvider({ model: 'gpt-4.1', client }) },
  {
    name: 'streamed',
    provider: (client) => withStreaming(createOpenAIProviderStream({ model: 'gpt-4.1', client })),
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

describe('a response stopped at the output-token limit, through an agent', () => {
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
      expect(error).toBeInstanceOf(OpenAIOutputLimitError);
      expect(isOpenAIOutputLimitError(error)).toBe(true);
      if (!isOpenAIOutputLimitError(error)) return;
      expect(error.provider).toBe('openai');
      expect(error.retryable).toBe(false);
      expect(error.responseId).toBe('chatcmpl-capped');
      expect(error.usage).toMatchObject({ completion: 12_000 });
      // The discarded response's tokens still count toward the run, beside the tool round's.
      expect(result.usage.completion).toBe(5 + 12_000);
      expect(notes).toEqual(['first']);
    });

    it(`never executes a tool call from a capped response, ${name}`, async () => {
      const { result, notes } = await runAgent(provider(serving([toolRound, cappedWithToolCall])));

      expect(notes).toEqual(['first']);
      expect(result.finishReason).toBe('error');
      const error = (result.error as AgentRunError).cause;
      expect(isOpenAIOutputLimitError(error)).toBe(true);
      expect(error).toMatchObject({ blockType: 'tool_call' });
    });
  }
});
