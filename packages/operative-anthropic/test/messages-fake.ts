/**
 * A fake `fetch` for the Messages endpoint, so a test drives the real `@anthropic-ai/sdk` and the
 * adapter over it. A script is one response, in the vendor's terms; the fake serves it whole or as
 * server-sent events, by the request's `stream` flag.
 */
import Anthropic from '@anthropic-ai/sdk';

export interface VendorUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheCreation?: number | undefined;
  readonly cacheRead?: number | undefined;
}

/** One Messages response. */
export interface MessageScript {
  readonly content: readonly Record<string, unknown>[];
  /** The `stop_reason`; `undefined` leaves the stream's `message_delta` off the wire. */
  readonly stopReason?: string | null | undefined;
  readonly usage?: VendorUsage | undefined;
  /** What `message_delta` reports; defaults to the usage's `output` alone. */
  readonly deltaUsage?: Record<string, unknown> | undefined;
  /** Streamed only: cut a tool call's JSON short, before its block stops. */
  readonly cutToolJson?: boolean | undefined;
  /** Streamed only: an SSE `error` event follows the blocks instead of `message_delta`. */
  readonly errorAfterBlocks?: { readonly type: string; readonly message: string } | undefined;
  /** Streamed only: the stream ends after the blocks, with no `message_delta` or `message_stop`. */
  readonly noTerminal?: boolean | undefined;
  readonly extra?: Record<string, unknown> | undefined;
  /** Streamed only: events to serve as-is, instead of building them from the fields above. */
  readonly rawEvents?: readonly unknown[] | undefined;
}

export function toolUse(id: string, input: Record<string, unknown>) {
  return { type: 'tool_use', id, name: 'record_note', input, caller: { type: 'direct' } };
}

export function textBlock(text: string) {
  return { type: 'text', text, citations: null };
}

function wireUsage(usage: VendorUsage | undefined) {
  return {
    input_tokens: usage?.input ?? 0,
    output_tokens: usage?.output ?? 0,
    cache_creation_input_tokens: usage?.cacheCreation ?? null,
    cache_read_input_tokens: usage?.cacheRead ?? null,
  };
}

function wholeBody(script: MessageScript) {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-4-5',
    content: script.content,
    stop_reason: script.stopReason === undefined ? null : script.stopReason,
    stop_sequence: null,
    usage: wireUsage(script.usage),
    ...script.extra,
  };
}

function blockEvents(block: Record<string, unknown>, index: number, cut: boolean) {
  const events: unknown[] = [];
  if (block['type'] === 'tool_use') {
    events.push({
      type: 'content_block_start',
      index,
      content_block: { ...block, input: {} },
    });
    const json = JSON.stringify(block['input']);
    const half = Math.floor(json.length / 2);
    events.push({
      type: 'content_block_delta',
      index,
      delta: { type: 'input_json_delta', partial_json: json.slice(0, half) },
    });
    if (cut) return events;
    events.push({
      type: 'content_block_delta',
      index,
      delta: { type: 'input_json_delta', partial_json: json.slice(half) },
    });
  } else if (block['type'] === 'text') {
    events.push({
      type: 'content_block_start',
      index,
      content_block: { type: 'text', text: '', citations: null },
    });
    if (block['text']) {
      events.push({
        type: 'content_block_delta',
        index,
        delta: { type: 'text_delta', text: block['text'] },
      });
    }
  } else {
    events.push({ type: 'content_block_start', index, content_block: block });
  }
  events.push({ type: 'content_block_stop', index });
  return events;
}

function streamEvents(script: MessageScript): unknown[] {
  if (script.rawEvents !== undefined) return [...script.rawEvents];
  const events: unknown[] = [
    {
      type: 'message_start',
      message: {
        ...wholeBody(script),
        content: [],
        stop_reason: null,
        // `message_start` reports the tokens generated so far. A stream with no `message_delta` has
        // nothing else to say how many were billed, so the script's total goes here.
        usage: {
          ...wireUsage(script.usage),
          output_tokens: script.noTerminal ? (script.usage?.output ?? 0) : 1,
        },
      },
    },
  ];
  script.content.forEach((block, index) => {
    events.push(...blockEvents(block, index, script.cutToolJson === true));
  });
  if (script.errorAfterBlocks !== undefined) {
    events.push({ type: 'error', error: script.errorAfterBlocks });
    return events;
  }
  if (script.noTerminal) return events;
  if (script.stopReason !== undefined) {
    events.push({
      type: 'message_delta',
      delta: { stop_reason: script.stopReason, stop_sequence: null },
      usage: script.deltaUsage ?? { output_tokens: script.usage?.output ?? 0 },
    });
  }
  events.push({ type: 'message_stop' });
  return events;
}

function serverSentEvents(events: readonly unknown[]): string {
  return events
    .map((event) => {
      const type = (event as { type: string }).type;
      return `event: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
    })
    .join('');
}

/** A `fetch` that answers each request with the next script, whole or streamed. */
export function servingScripts(scripts: readonly MessageScript[]) {
  const queue = [...scripts];
  return async (_input: unknown, init?: { body?: unknown }): Promise<Response> => {
    const script = queue.shift();
    if (script === undefined) throw new Error('the fake fetch ran out of scripted responses');
    const body = JSON.parse(String(init?.body)) as { stream?: boolean };
    if (body.stream !== true) return Response.json(wholeBody(script));
    return new Response(serverSentEvents(streamEvents(script)), {
      headers: { 'content-type': 'text/event-stream' },
    });
  };
}

export function sdkOver(fetch: ReturnType<typeof servingScripts>) {
  return new Anthropic({ apiKey: 'sk-test', fetch, maxRetries: 0 });
}
