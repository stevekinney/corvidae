/**
 * A fake `fetch` for the Responses endpoint, so a test drives the real `openai` SDK and the adapter
 * over it. A script is one response, in the vendor's terms; the fake serves it whole or as
 * server-sent events, by the request's `stream` flag, and records every request it receives.
 */
import OpenAI from 'openai';

import type { TokenUsage } from '@lostgradient/operative/provider-kit';

export interface ResponsesToolCall {
  readonly id: string;
  readonly name: string;
  /** The arguments exactly as the wire carries them: a JSON string, valid or not. */
  readonly arguments: string;
}

export interface ResponsesReasoning {
  readonly id?: string;
  readonly encrypted: string;
  readonly summary?: readonly string[];
}

/** One Responses response. Output items go out in order: reasoning, the message, then the calls. */
export interface ResponsesScript {
  /** The final status; `completed` by default. */
  readonly status?: string | undefined;
  /** `incomplete_details.reason` for an `incomplete` response. */
  readonly incompleteReason?: string | undefined;
  /** The `error` of a `failed` response. */
  readonly failure?: { readonly code: string; readonly message: string } | undefined;
  readonly text?: string | undefined;
  readonly refusal?: string | undefined;
  readonly reasoning?: readonly ResponsesReasoning[] | undefined;
  readonly calls?: readonly ResponsesToolCall[] | undefined;
  /** Output items of any other type, after the calls, served as they are. */
  readonly otherItems?: readonly unknown[] | undefined;
  readonly usage?: (TokenUsage & { readonly cached?: number | undefined }) | undefined;
  /** A stream with no terminal event at all. */
  readonly omitTerminal?: boolean | undefined;
  /** A terminal event whose response lists no output, though the items were sent as done. */
  readonly emptyTerminalOutput?: boolean | undefined;
  /** A stream that sends no `output_item.done` events: the terminal response carries the items. */
  readonly omitItemDone?: boolean | undefined;
  /** A body to serve as-is, instead of building one from the fields above. */
  readonly rawBody?: unknown;
  /** Server-sent events to serve as-is, each `{ event?, data }`, instead of building them. */
  readonly rawEvents?: ReadonlyArray<{ event?: string; data: unknown }> | undefined;
}

/** A request the fake received. */
export interface RecordedRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: Record<string, unknown>;
}

function wireUsage(usage: NonNullable<ResponsesScript['usage']>) {
  const cached = usage.cached;
  return {
    input_tokens: usage.prompt + (cached ?? 0),
    ...(cached === undefined ? {} : { input_tokens_details: { cached_tokens: cached } }),
    output_tokens: usage.completion,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: usage.total,
  };
}

function reasoningItem(reasoning: ResponsesReasoning, index: number) {
  return {
    type: 'reasoning',
    id: reasoning.id ?? `rs_${index}`,
    summary: (reasoning.summary ?? []).map((text) => ({ type: 'summary_text', text })),
    encrypted_content: reasoning.encrypted,
  };
}

function outputItems(script: ResponsesScript): unknown[] {
  const items: unknown[] = (script.reasoning ?? []).map(reasoningItem);
  const content: unknown[] = [];
  if (script.text) content.push({ type: 'output_text', text: script.text, annotations: [] });
  if (script.refusal !== undefined) content.push({ type: 'refusal', refusal: script.refusal });
  if (content.length > 0) {
    items.push({
      type: 'message',
      id: 'msg_test',
      role: 'assistant',
      status: 'completed',
      content,
    });
  }
  (script.calls ?? []).forEach((call, index) => {
    items.push({
      type: 'function_call',
      id: `fc_${index}`,
      call_id: call.id,
      name: call.name,
      arguments: call.arguments,
      status: 'completed',
    });
  });
  items.push(...(script.otherItems ?? []));
  return items;
}

function responseBody(script: ResponsesScript, output: unknown[]) {
  const status = script.status ?? 'completed';
  return {
    id: 'resp_test',
    object: 'response',
    created_at: 1,
    model: 'gpt-4o',
    status,
    error: script.failure === undefined ? null : script.failure,
    incomplete_details:
      script.incompleteReason === undefined ? null : { reason: script.incompleteReason },
    output,
    ...(script.usage === undefined ? {} : { usage: wireUsage(script.usage) }),
  };
}

function terminalType(status: string): string {
  if (status === 'incomplete') return 'response.incomplete';
  if (status === 'failed') return 'response.failed';
  return 'response.completed';
}

function splitInHalf(text: string): [string, string] {
  const half = Math.floor(text.length / 2);
  return [text.slice(0, half), text.slice(half)];
}

function streamEvents(script: ResponsesScript): Array<{ event?: string; data: unknown }> {
  if (script.rawEvents !== undefined) return [...script.rawEvents];
  const output = outputItems(script);
  const events: unknown[] = [{ type: 'response.created', response: responseBody(script, []) }];
  output.forEach((item, outputIndex) => {
    const record = item as Record<string, unknown>;
    if (record['type'] === 'function_call') {
      events.push({
        type: 'response.output_item.added',
        output_index: outputIndex,
        item: { ...record, arguments: '' },
      });
      const [first, second] = splitInHalf(String(record['arguments']));
      for (const delta of [first, second]) {
        if (delta === '') continue;
        events.push({
          type: 'response.function_call_arguments.delta',
          item_id: record['id'],
          output_index: outputIndex,
          delta,
        });
      }
    } else if (record['type'] === 'message') {
      events.push({
        type: 'response.output_item.added',
        output_index: outputIndex,
        item: { ...record, content: [] },
      });
      const text = (record['content'] as Array<Record<string, unknown>>).find(
        (part) => part['type'] === 'output_text',
      )?.['text'];
      if (typeof text === 'string') {
        for (const delta of splitInHalf(text)) {
          if (delta === '') continue;
          events.push({
            type: 'response.output_text.delta',
            item_id: record['id'],
            output_index: outputIndex,
            content_index: 0,
            delta,
          });
        }
      }
    } else {
      events.push({ type: 'response.output_item.added', output_index: outputIndex, item });
    }
    if (script.omitItemDone !== true) {
      events.push({ type: 'response.output_item.done', output_index: outputIndex, item });
    }
  });
  const status = script.status ?? 'completed';
  if (script.omitTerminal !== true) {
    events.push({
      type: terminalType(status),
      response: responseBody(script, script.emptyTerminalOutput === true ? [] : output),
    });
  }
  return events.map((data) => ({ event: (data as { type: string }).type, data }));
}

function serverSentEvents(
  events: ReadonlyArray<{ event?: string; data: unknown }>,
  done: boolean,
): string {
  const lines = events.map(
    ({ event, data }) =>
      `${event === undefined ? '' : `event: ${event}\n`}data: ${JSON.stringify(data)}\n\n`,
  );
  if (done) lines.push('data: [DONE]\n\n');
  return lines.join('');
}

/** What a request's answer is: a script, or a ready response (an HTTP failure, say). */
export type ResponsesAnswer = ResponsesScript | ((request: RecordedRequest) => Response);

/** The fake endpoint: its `fetch`, the requests it received, and an SDK client over it. */
export interface ResponsesFake {
  readonly fetch: (
    input: unknown,
    init?: { body?: unknown; headers?: unknown; method?: string },
  ) => Promise<Response>;
  readonly requests: RecordedRequest[];
  /** The real SDK, with no retries of its own, holding the API key `sk-test`, over the fake. */
  sdk(): OpenAI;
}

/** The fields the plan endpoint rejects: sending one is a `subscription_sharing_unsupported_capability`. */
export const PLAN_REJECTED_FIELDS: readonly string[] = [
  'background',
  'conversation',
  'max_output_tokens',
  'max_tool_calls',
  'metadata',
  'moderation',
  'multi_agent',
  'prompt',
  'prompt_cache_retention',
  'safety_identifier',
  'temperature',
  'top_logprobs',
  'top_p',
  'truncation',
  'user',
  'previous_response_id',
];

/** What the plan endpoint refuses in a request body, named as it names it, or `undefined` if nothing. */
function planRejection(body: Record<string, unknown>): string | undefined {
  const rejected = PLAN_REJECTED_FIELDS.find((field) => Object.hasOwn(body, field));
  if (rejected !== undefined) return rejected;
  if (!Array.isArray(body['input'])) return 'input';
  const system = (body['input'] as Array<Record<string, unknown>>).some(
    (item) => item['role'] === 'system',
  );
  if (system) return 'input';
  if (body['stream'] !== true) return 'stream';
  if (body['store'] !== false) return 'store';
  return undefined;
}

/** The options of {@link createResponsesFake}. */
export interface ResponsesFakeOptions {
  /**
   * Behave as the ChatGPT plan endpoint: answer 400 `subscription_sharing_unsupported_capability`,
   * with `param`, to a rejected field, a system-role item, or a request without `stream: true` and
   * `store: false`, and 401 to the SDK client's own API key (`sk-test`), which a plan never sends.
   */
  readonly plan?: boolean | undefined;
}

/** A `fetch` that answers each request with the next script, whole or streamed. */
export function createResponsesFake(
  answers: readonly ResponsesAnswer[],
  fakeOptions: ResponsesFakeOptions = {},
): ResponsesFake {
  const queue = [...answers];
  const requests: RecordedRequest[] = [];
  const fakeFetch: ResponsesFake['fetch'] = async (input, init) => {
    const body =
      init?.body === undefined ? {} : (JSON.parse(init.body as string) as Record<string, unknown>);
    const request: RecordedRequest = {
      url: String(input),
      method: init?.method ?? 'POST',
      headers: new Headers(init?.headers as HeadersInit | undefined),
      body,
    };
    requests.push(request);
    if (fakeOptions.plan === true && init?.body !== undefined) {
      if (request.headers.get('authorization') === 'Bearer sk-test') {
        return failureResponse(401, { error: { message: 'Not a plan token.' } });
      }
      const param = planRejection(body);
      if (param !== undefined) {
        return failureResponse(400, {
          error: {
            code: 'subscription_sharing_unsupported_capability',
            message: `The plan endpoint does not accept ${param}.`,
            param,
          },
        });
      }
    }
    const answer = queue.shift();
    if (answer === undefined) throw new Error('the fake fetch ran out of scripted responses');
    if (typeof answer === 'function') return answer(request);
    // A request with no body is a GET (the model list): its script's raw body is the answer.
    if (init?.body === undefined) return Response.json(answer.rawBody);
    if (body['stream'] !== true)
      return Response.json(answer.rawBody ?? responseBody(answer, outputItems(answer)));
    return new Response(serverSentEvents(streamEvents(answer), answer.rawEvents === undefined), {
      headers: { 'content-type': 'text/event-stream' },
    });
  };
  return {
    fetch: fakeFetch,
    requests,
    sdk: () =>
      new OpenAI({ apiKey: 'sk-test', fetch: fakeFetch as unknown as typeof fetch, maxRetries: 0 }),
  };
}

/** A JSON failure response, as the endpoint answers before a stream opens. */
export function failureResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return Response.json(body, { status, headers });
}
