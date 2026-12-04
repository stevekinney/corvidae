/**
 * A fake `fetch` for the Chat Completions endpoint, so a test drives the real `openai` SDK and the
 * adapter over it. A script is one response, in the vendor's terms; the fake serves it whole or as
 * server-sent events, by the request's `stream` flag.
 */
import OpenAI from 'openai';

import type { TokenUsage } from '@lostgradient/operative/provider-kit';

export interface VendorToolCall {
  readonly id: string;
  readonly name: string;
  /** The arguments exactly as the wire carries them: a JSON string, valid or not. */
  readonly arguments: string;
}

/** One Chat Completions response. */
export interface VendorScript {
  /** The `finish_reason`; `undefined` leaves it off the wire, `null` sends null. */
  readonly finish?: string | null | undefined;
  readonly text?: string | null | undefined;
  readonly refusal?: string | undefined;
  readonly calls?: readonly VendorToolCall[] | undefined;
  readonly usage?: TokenUsage | undefined;
  /** A body to serve as-is, instead of building one from the fields above. */
  readonly rawBody?: unknown;
  /** Server-sent events to serve as-is (each `data:` payload), instead of building them. */
  readonly rawEvents?: readonly unknown[] | undefined;
}

function wireUsage(usage: TokenUsage) {
  return {
    prompt_tokens: usage.prompt,
    completion_tokens: usage.completion,
    total_tokens: usage.total,
  };
}

function wholeBody(script: VendorScript): unknown {
  if (script.rawBody !== undefined) return script.rawBody;
  return {
    id: 'chatcmpl-test',
    object: 'chat.completion',
    created: 1,
    model: 'gpt-4o',
    choices: [
      {
        index: 0,
        ...(script.finish === undefined ? {} : { finish_reason: script.finish }),
        message: {
          role: 'assistant',
          content: script.text ?? null,
          ...(script.refusal === undefined ? {} : { refusal: script.refusal }),
          ...(script.calls === undefined || script.calls.length === 0
            ? {}
            : {
                tool_calls: script.calls.map((call) => ({
                  id: call.id,
                  type: 'function',
                  function: { name: call.name, arguments: call.arguments },
                })),
              }),
        },
      },
    ],
    ...(script.usage === undefined ? {} : { usage: wireUsage(script.usage) }),
  };
}

function chunk(delta: unknown, finish?: string | null) {
  return {
    id: 'chatcmpl-test',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'gpt-4o',
    choices: [{ index: 0, delta, ...(finish === undefined ? {} : { finish_reason: finish }) }],
  };
}

function streamEvents(script: VendorScript): unknown[] {
  if (script.rawEvents !== undefined) return [...script.rawEvents];
  const events: unknown[] = [];
  if (script.refusal !== undefined) events.push(chunk({ refusal: script.refusal }));
  if (script.text) events.push(chunk({ content: script.text }));
  (script.calls ?? []).forEach((call, index) => {
    const half = Math.floor(call.arguments.length / 2);
    events.push(
      chunk({
        tool_calls: [
          {
            index,
            id: call.id,
            type: 'function',
            function: { name: call.name, arguments: call.arguments.slice(0, half) },
          },
        ],
      }),
      chunk({
        tool_calls: [{ index, function: { arguments: call.arguments.slice(half) } }],
      }),
    );
  });
  // A script with no `finish` is a stream that never delivers a terminal chunk.
  if (script.finish !== undefined) events.push(chunk({}, script.finish));
  if (script.usage !== undefined) {
    events.push({
      id: 'chatcmpl-test',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'gpt-4o',
      choices: [],
      usage: wireUsage(script.usage),
    });
  }
  return events;
}

function serverSentEvents(events: readonly unknown[], done: boolean): string {
  const lines = events.map((event) => `data: ${JSON.stringify(event)}\n\n`);
  if (done) lines.push('data: [DONE]\n\n');
  return lines.join('');
}

/** A `fetch` that answers each request with the next script, whole or streamed. */
export function servingScripts(scripts: readonly VendorScript[]) {
  const queue = [...scripts];
  return async (_input: unknown, init?: { body?: unknown }): Promise<Response> => {
    const script = queue.shift();
    if (script === undefined) throw new Error('the fake fetch ran out of scripted responses');
    const body = JSON.parse(String(init?.body)) as { stream?: boolean };
    if (body.stream !== true) return Response.json(wholeBody(script));
    return new Response(serverSentEvents(streamEvents(script), script.rawEvents === undefined), {
      headers: { 'content-type': 'text/event-stream' },
    });
  };
}

/** The real SDK, with no retries of its own, over a fake `fetch`. */
export function sdkOver(fetch: ReturnType<typeof servingScripts>) {
  return new OpenAI({ apiKey: 'sk-test', fetch, maxRetries: 0 });
}
