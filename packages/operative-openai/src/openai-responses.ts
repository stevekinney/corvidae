import type { JSONValue } from 'conversationalist';
import { OPENAI_RESPONSES_REASONING_METADATA_KEY, toOpenAIResponsesInput } from 'conversationalist';

import type {
  GenerateContext,
  GenerateFunction,
  GenerateResponse,
  StreamingGenerateFunction,
  StreamingHandle,
} from '@lostgradient/operative/provider-kit';
import {
  assertProviderStop,
  concatenateTextParts,
  isProviderContractError,
  isStrictCompatible,
  ProviderContractError,
  ProviderError,
  ProviderStopError,
  resolveCommonParameters,
  unstatedCounts,
  withBackendDescriptors,
  withInputLineage,
} from '@lostgradient/operative/provider-kit';
import {
  OPENAI_RESPONSES_PROVIDER,
  openAIResponsesRows,
  resolveOpenAIEffort,
  resolveOpenAIModel,
} from './openai-catalog.ts';
import { OpenAIOutputLimitError } from './openai-errors.ts';
import type { OpenAIPlanError } from './openai-plan.ts';
import {
  OPENAI_PLAN_BASE_URL,
  planErrorFromFailedResponse,
  planErrorFromThrown,
  resolvePlanToken,
} from './openai-plan.ts';
import { toOpenAIResponseFormat } from './openai-response-format.ts';
import type {
  OpenAIPlanTokenFunction,
  OpenAIResponse,
  OpenAIResponsesClient,
  OpenAIResponsesCreateRequest,
  OpenAIResponsesPlanProviderOptions,
  OpenAIResponsesProviderOptions,
  OpenAIResponsesRequestOptions,
  OpenAIResponsesStreamEvent,
  OpenAIResponsesStreamingClient,
  OpenAIResponsesStreamProviderOptions,
  OpenAIResponsesUsage,
} from './openai-responses-types.ts';
import { parseFunctionToolCalls } from './openai-tool-calls.ts';
import { toOpenAIToolChoice } from './openai-tool-choice.ts';

/** The provider name every error carries: the Responses rows are named apart, the vendor is not. */
const PROVIDER = 'openai';

/** The request field that asks the API to return reasoning the stateless history can replay. */
const REASONING_INCLUDE = 'reasoning.encrypted_content';

type Usage = GenerateResponse['usage'];
type CommonParameters = ReturnType<typeof resolveCommonParameters>;
type OutputItem = { readonly type: string };

/** What a factory resolves once, from its options. */
interface Settings {
  readonly model: string;
  readonly effort: ReturnType<typeof resolveOpenAIEffort>;
  readonly common: CommonParameters;
  readonly baseURL: string | undefined;
  /** The plan's token function; its presence is plan mode. */
  readonly token: OpenAIPlanTokenFunction | undefined;
  // Snapshots of the caller-owned options the request reads after its first `await`.
  readonly toolChoice: RequestOptionsSource['toolChoice'];
  readonly responseFormat: RequestOptionsSource['responseFormat'];
  readonly requestMetadata: RequestOptionsSource['requestMetadata'];
}

/** A response as the provider reads it, whole or assembled from a stream. */
interface FinishedResponse {
  readonly id: string | undefined;
  readonly status: string | undefined;
  readonly error: OpenAIResponse['error'];
  readonly incompleteReason: string | undefined;
  readonly output: ReadonlyArray<OutputItem>;
  readonly usage: OpenAIResponsesUsage | null | undefined;
}

/** The options the request itself reads; the injected client is the factories' own. */
type RequestOptionsSource = Omit<OpenAIResponsesStreamProviderOptions, 'client'>;

/**
 * Resolves a factory's options once. A `token` function selects ChatGPT plan mode: the model is
 * sent unchanged (a plan names its own slugs), and `apiKey` beside it is a `TypeError`, so the
 * plan's token and an API key can never both be configured.
 */
function resolveSettings(options: RequestOptionsSource): Settings {
  const { token } = options;
  if (token !== undefined && typeof token !== 'function') {
    throw new TypeError('The OpenAI Responses provider `token` option must be a function.');
  }
  if (token !== undefined && options.apiKey !== undefined) {
    throw new TypeError(
      'The OpenAI Responses provider takes a `token` or an `apiKey`, not both: a ChatGPT plan request never carries an API key.',
    );
  }
  const model = token === undefined ? resolveOpenAIModel(options.model) : options.model;
  return {
    model,
    effort: options.effort ? resolveOpenAIEffort(options.effort, model) : undefined,
    common: resolveCommonParameters(options),
    baseURL: options.baseURL,
    token,
    toolChoice: options.toolChoice,
    responseFormat: options.responseFormat,
    requestMetadata: options.requestMetadata ? { ...options.requestMetadata } : undefined,
  };
}

/**
 * Billed usage from a Responses `usage` payload. `input_tokens` includes the cached ones, so they
 * are subtracted out of `prompt` (never below zero), as for Chat Completions; `cacheReadTokens` is
 * set only when reported, and `cacheCreationTokens` never is.
 */
function buildResponsesUsage(usage: OpenAIResponsesUsage): NonNullable<Usage> {
  const inputTokens = usage.input_tokens ?? 0;
  const outputTokens = usage.output_tokens ?? 0;
  const cachedTokens = usage.input_tokens_details?.cached_tokens;
  return {
    prompt: cachedTokens !== undefined ? Math.max(inputTokens - cachedTokens, 0) : inputTokens,
    completion: outputTokens,
    total: usage.total_tokens ?? inputTokens + outputTokens,
    ...unstatedCounts(usage.input_tokens, usage.output_tokens, usage.total_tokens),
    ...(cachedTokens !== undefined ? { cacheReadTokens: cachedTokens } : {}),
  };
}

function usageOf(usage: OpenAIResponsesUsage | null | undefined): Usage | undefined {
  return usage === null || usage === undefined ? undefined : buildResponsesUsage(usage);
}

function readRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function jsonSafe(value: unknown): JSONValue | undefined {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? undefined : (JSON.parse(serialized) as JSONValue);
  } catch {
    return undefined;
  }
}

/** What the factories build before the request goes out. */
interface BuiltRequest {
  readonly params: OpenAIResponsesCreateRequest;
  readonly lineage: Parameters<typeof withInputLineage>[1];
  readonly dropped: readonly string[];
  readonly effectiveEffort: string;
}

async function buildRequest(
  context: GenerateContext,
  settings: Settings,
  stream: boolean,
): Promise<BuiltRequest> {
  // A plan request always streams, and carries none of the sampling, cap or metadata settings the
  // plan endpoint rejects: each one set is dropped and named, never sent and never a refusal.
  const plan = settings.token !== undefined;
  // The step's steered effort, read per call, not the construction-time one. A model that takes no
  // reasoning effort resolves it to `undefined`: the parameter is omitted.
  const stepEffort =
    context.steering?.effort === undefined
      ? settings.effort
      : resolveOpenAIEffort(context.steering.effort, settings.model);
  const { instructions, input, lineage } = toOpenAIResponsesInput(context.conversation.current, {
    sources: context.resolvedSources,
  });
  const tools = await context.toolbox.toOpenAIResponsesTools();
  const hasTools = tools.length > 0;

  const params: OpenAIResponsesCreateRequest = {
    model: settings.model,
    input,
    store: false,
    include: [REASONING_INCLUDE],
  };
  if (stream || plan) params['stream'] = true;
  // System and developer content is never an input item: the Responses `input` has no system role.
  if (instructions.length > 0) {
    params['instructions'] = instructions.map((entry) => entry.content).join('\n\n');
  }
  if (stepEffort !== undefined) params['reasoning'] = { effort: stepEffort };
  if (hasTools && settings.toolChoice !== 'none') {
    // The plan endpoint rejects function schemas outside its strict subset. The toolbox still
    // validates every call against the original schema before execution in either mode.
    params['tools'] = plan
      ? tools.map((tool) =>
          tool.strict === true && !isStrictCompatible(tool.parameters)
            ? { ...tool, strict: false }
            : tool,
        )
      : tools;
  }
  if (hasTools && settings.toolChoice && settings.toolChoice !== 'none') {
    const choice = toOpenAIToolChoice(settings.toolChoice);
    params['tool_choice'] =
      typeof choice === 'string' ? choice : { type: 'function', name: choice.function.name };
  }
  const responseFormat = settings.responseFormat ?? context.responseFormat;
  const adapted = responseFormat === undefined ? undefined : toOpenAIResponseFormat(responseFormat);
  if (adapted?.type === 'json_object') params['text'] = { format: { type: 'json_object' } };
  if (adapted?.type === 'json_schema') {
    params['text'] = { format: { type: 'json_schema', ...adapted.json_schema } };
  }
  // The endpoint has no `stop` field, so `stopSequences` is always dropped; the rest only on a plan.
  const dropped: string[] = settings.common.stopSequences ? ['stopSequences'] : [];
  const settingsToSend: ReadonlyArray<readonly [name: string, field: string, value: unknown]> = [
    ['maximumTokens', 'max_output_tokens', context.maximumTokens ?? settings.common.maximumTokens],
    ['requestMetadata', 'metadata', settings.requestMetadata || undefined],
    ['temperature', 'temperature', settings.common.temperature],
    ['topP', 'top_p', settings.common.topP],
  ];
  for (const [name, field, value] of settingsToSend) {
    if (value === undefined) continue;
    if (plan) dropped.push(name);
    else (params as Record<string, unknown>)[field] = value;
  }
  return {
    params,
    lineage,
    dropped: dropped.toSorted(),
    effectiveEffort: stepEffort ?? 'none',
  };
}

/**
 * The request options: the abort signal goes here, never in the body, and on a plan the token,
 * asked of the host once for this request, as its `Authorization` header. The header replaces the
 * client's own, so an injected client that holds an API key still sends the plan's token; the
 * provider keeps the token nowhere.
 */
async function requestOptionsFor(
  context: GenerateContext,
  settings: Settings,
): Promise<OpenAIResponsesRequestOptions | undefined> {
  const headers =
    settings.token === undefined
      ? undefined
      : { Authorization: `Bearer ${await resolvePlanToken(settings.token)}` };
  if (headers === undefined && context.signal === undefined) return undefined;
  return {
    ...(context.signal ? { signal: context.signal } : {}),
    // A plan failure is never resent by the provider's own transport, whatever the client's default.
    ...(headers === undefined ? {} : { headers, maxRetries: 0 }),
  };
}

/**
 * Fails typed unless the response ended as `completed`, before any of its text or tool calls is
 * returned. An output limit keeps {@link OpenAIOutputLimitError}; every other abnormal end is the
 * shared stop error, with the response's billed usage.
 */
function assertResponsesStop(
  finished: FinishedResponse,
  usage: Usage | undefined,
  toolCallCount: number,
  plan: boolean,
): void {
  const { status } = finished;
  if (status === 'completed') return;
  if (status === 'incomplete') {
    const reason = finished.incompleteReason;
    if (reason === 'max_output_tokens') {
      throw new OpenAIOutputLimitError({ usage, responseId: finished.id, toolCallCount });
    }
    assertProviderStop({
      provider: PROVIDER,
      stop: reason === 'content_filter' ? 'content-filter' : 'unrecognized',
      rawStop: reason ?? 'incomplete',
      usage,
      toolCallCount,
    });
  }
  if (status === 'failed') {
    // On a plan, the usage limit and the usage outage arrive in a stream as a failed response.
    const planFailure = plan
      ? planErrorFromFailedResponse({
          code: readString(finished.error?.code),
          message: readString(finished.error?.message),
          responseId: finished.id,
          usage,
        })
      : undefined;
    if (planFailure !== undefined) throw planFailure;
    assertProviderStop({
      provider: PROVIDER,
      stop: 'provider-error',
      rawStop: readString(finished.error?.code),
      usage,
      toolCallCount,
      detail: readString(finished.error?.message),
    });
  }
  assertProviderStop({
    provider: PROVIDER,
    stop: status === undefined ? 'no-terminal-signal' : 'unrecognized',
    rawStop: status,
    usage,
    toolCallCount,
  });
}

/** What the output items of a finished response add up to. */
interface Assembled {
  readonly text: string;
  readonly refusal: string;
  readonly reasoning: JSONValue[];
  readonly calls: Array<{ id: string; function: { name: string; arguments: string } }>;
}

function assembleOutput(output: ReadonlyArray<OutputItem>, usage: Usage | undefined): Assembled {
  let text = '';
  let refusal = '';
  const reasoning: JSONValue[] = [];
  const calls: Assembled['calls'] = [];
  output.forEach((entry, index) => {
    const item = readRecord(entry);
    if (entry.type === 'message') {
      const content = Array.isArray(item['content']) ? (item['content'] as unknown[]) : [];
      for (const part of content) {
        const record = readRecord(part);
        if (record['type'] === 'output_text') text += readString(record['text']) ?? '';
        if (record['type'] === 'refusal') refusal += readString(record['refusal']) ?? '';
      }
    } else if (entry.type === 'function_call') {
      const callId = readString(item['call_id']);
      const name = readString(item['name']);
      if (callId === undefined || callId === '' || name === undefined) {
        throw new ProviderError({
          provider: PROVIDER,
          cause: undefined,
          message: `[provider:${PROVIDER}] the function call at output index ${index} has no call_id or name`,
          usage,
        });
      }
      calls.push({
        id: callId,
        function: { name, arguments: readString(item['arguments']) ?? '' },
      });
    } else if (entry.type === 'reasoning') {
      // The identifier is dropped: the request is stateless and the item is replayed without it.
      const { id: _identifier, ...kept } = item;
      const safe = jsonSafe(kept);
      if (safe !== undefined) reasoning.push(safe);
    } else {
      throw new ProviderContractError({
        provider: PROVIDER,
        reason: 'unlisted-block',
        blockType: entry.type,
        partIndex: index,
        usage,
        // Output is assembled only after the response's status was checked.
        stopSeen: true,
      });
    }
  });
  return { text, refusal, reasoning, calls };
}

/** Maps a finished response to Operative's, or fails typed. Whole and streamed share it. */
function interpretResponse(
  finished: FinishedResponse,
  built: BuiltRequest,
  settings: Settings,
): GenerateResponse {
  const usage = usageOf(finished.usage);
  const callCount = finished.output.filter((item) => item.type === 'function_call').length;
  assertResponsesStop(finished, usage, callCount, settings.token !== undefined);
  const { text, refusal, reasoning, calls } = assembleOutput(finished.output, usage);
  // A refusal beside an answer is model output kept in metadata; one with no text is the response.
  if (refusal !== '' && text === '') {
    assertProviderStop({
      provider: PROVIDER,
      stop: 'refusal',
      rawStop: finished.status,
      usage,
      toolCallCount: callCount,
      detail: `The model said: ${refusal}`,
    });
  }
  const toolCalls = parseFunctionToolCalls(calls, { provider: PROVIDER, usage });
  return finish({ text, refusal, reasoning, toolCalls, usage }, built, settings);
}

function finish(
  response: {
    text: string;
    refusal: string;
    reasoning: JSONValue[];
    toolCalls: GenerateResponse['toolCalls'];
    usage: Usage | undefined;
  },
  built: BuiltRequest,
  settings: Settings,
): GenerateResponse {
  const parts: GenerateResponse['parts'] =
    response.text === '' ? [] : [{ type: 'text', text: response.text }];
  const [only, ...several] = response.reasoning;
  return withInputLineage(
    {
      content: concatenateTextParts(parts ?? []),
      parts,
      toolCalls: response.toolCalls,
      usage: response.usage,
      metadata: {
        ...(response.refusal !== '' ? { refusal: response.refusal } : {}),
        ...(only === undefined
          ? {}
          : {
              [OPENAI_RESPONSES_REASONING_METADATA_KEY]:
                several.length === 0 ? only : response.reasoning,
            }),
        ...(built.dropped.length > 0 ? { droppedParameters: [...built.dropped] } : {}),
        effectiveModel: settings.model,
        effectiveEffort: built.effectiveEffort,
      },
    },
    built.lineage,
  );
}

/** The error message for a failure with a vendor code and no HTTP status: its code and message. */
function describeFailure(cause: unknown): string | undefined {
  const record = readRecord(cause);
  const code = readString(record['code']);
  const message = readString(record['message']);
  if (code === undefined || typeof record['status'] === 'number') return undefined;
  return `[provider:${PROVIDER}] ${code}${message === undefined ? '' : `: ${message}`}`;
}

function wrapFailure(error: unknown, usage: Usage | undefined, plan: boolean): ProviderError {
  if (error instanceof ProviderError) return error;
  // On a plan, a failure the endpoint explains is typed by what it said; any other is the same
  // ProviderError an API-key request gets.
  const planFailure = plan ? planErrorFromThrown(error) : undefined;
  if (planFailure !== undefined) return planFailure;
  return new ProviderError({
    provider: PROVIDER,
    cause: error,
    message: describeFailure(error),
    usage,
  });
}

/** The key a client built for a plan holds: not a credential, only what the SDK demands. */
const PLAN_PLACEHOLDER_KEY = 'chatgpt-plan';

/**
 * Loads the OpenAI SDK on first use and builds one client, once. An injected client is used as is.
 */
function clientLoader<Client>(options: {
  client?: Client | undefined;
  apiKey?: string | undefined;
  baseURL?: string | undefined;
  plan?: boolean | undefined;
}): () => Promise<Client> {
  let clientPromise: Promise<Client> | undefined;
  return () => {
    if (options.client) return Promise.resolve(options.client);
    clientPromise ??= import('openai').then((module) => {
      const OpenAI = module.default ?? module.OpenAI;
      const clientOptions: Record<string, unknown> = {};
      if (options.plan) {
        // A plan request carries its token per request, so the client holds a fixed placeholder
        // instead of reading `OPENAI_API_KEY`, resends nothing (a usage limit must cost one
        // request), and reads no organization, project or base URL from the environment, so the
        // token goes only where the host pointed it.
        clientOptions['apiKey'] = PLAN_PLACEHOLDER_KEY;
        clientOptions['maxRetries'] = 0;
        clientOptions['organization'] = null;
        clientOptions['project'] = null;
        clientOptions['baseURL'] = options.baseURL || OPENAI_PLAN_BASE_URL;
      } else {
        if (options.apiKey) clientOptions['apiKey'] = options.apiKey;
        if (options.baseURL) clientOptions['baseURL'] = options.baseURL;
      }
      return new OpenAI(clientOptions) as unknown as Client;
    });
    return clientPromise;
  };
}

function descriptorsFor(model: string, baseURL: string | undefined) {
  return openAIResponsesRows({ baseURL }).filter(
    (descriptor) => descriptor.provider === OPENAI_RESPONSES_PROVIDER && descriptor.model === model,
  );
}

/**
 * Creates a GenerateFunction backed by the OpenAI Responses API.
 *
 * The provider is stateless: every request sets `store: false`, asks for encrypted reasoning, and
 * carries the whole history in `input`. When no `client` is provided, it dynamically imports
 * `openai` on first call and constructs one using `apiKey` or the `OPENAI_API_KEY` env var.
 *
 * A `token` function in place of an API key selects ChatGPT plan mode: the provider calls it once
 * before every request, sends the result as that request's bearer token, and collects the stream
 * the plan endpoint requires, so the injected client is a streaming one. See
 * {@link OpenAIPlanError} for the failures it types.
 */
export function createOpenAIResponsesProvider(
  options: OpenAIResponsesProviderOptions,
): GenerateFunction;
/**
 * Creates a GenerateFunction on a ChatGPT plan: `options.token` supplies the access token, and the
 * injected `client`, when there is one, is a streaming client.
 */
export function createOpenAIResponsesProvider(
  options: OpenAIResponsesPlanProviderOptions,
): GenerateFunction;
export function createOpenAIResponsesProvider(
  options: OpenAIResponsesProviderOptions | OpenAIResponsesPlanProviderOptions,
): GenerateFunction {
  const settings = resolveSettings(options);
  if (options.token !== undefined) return createPlanGenerate(options, settings);
  const getClient = clientLoader<OpenAIResponsesClient>(options);

  const generate: GenerateFunction = async (
    context: GenerateContext,
  ): Promise<GenerateResponse> => {
    const client = await getClient();
    const built = await buildRequest(context, settings, false);
    const requestOptions = await requestOptionsFor(context, settings);
    // Outside the `try` so any failure after the body arrived reports what it billed.
    let usage: Usage | undefined;
    try {
      const response = await client.responses.create(built.params, requestOptions);
      usage = usageOf(response.usage);
      return interpretResponse(
        {
          id: response.id,
          status: response.status,
          error: response.error,
          incompleteReason: response.incomplete_details?.reason,
          output: response.output ?? [],
          usage: response.usage,
        },
        built,
        settings,
      );
    } catch (error) {
      if (isProviderContractError(error)) throw error;
      throw wrapFailure(error, usage, false);
    }
  };

  return withBackendDescriptors(generate, descriptorsFor(settings.model, settings.baseURL));
}

/** What the plan's whole call reports a stream to: nothing, it only collects the result. */
const PLAN_COLLECTOR: StreamingHandle = { messageId: 'plan', update: () => {} };

/**
 * The whole-response provider on a plan. The plan endpoint answers only a stream, so the call
 * collects one; for one script it returns what the API-key whole path returns.
 */
function createPlanGenerate(
  options: OpenAIResponsesPlanProviderOptions,
  settings: Settings,
): GenerateFunction {
  const getClient = clientLoader<OpenAIResponsesStreamingClient>({ ...options, plan: true });
  const generate: GenerateFunction = async (context) =>
    streamTurn(context, PLAN_COLLECTOR, await getClient(), settings);
  return withBackendDescriptors(generate, descriptorsFor(settings.model, settings.baseURL));
}

/** What a stream's events add up to. */
interface StreamState {
  text: string;
  textSequence: number;
  readonly done: Map<number, OutputItem>;
  readonly pending: Map<
    number,
    { callId: string | undefined; name: string; arguments: string; blockId: string | undefined }
  >;
  terminal: { type: string; response: Record<string, unknown> } | undefined;
}

function announceToolCall(
  streaming: StreamingHandle,
  call: StreamState['pending'] extends Map<number, infer Call> ? Call : never,
): void {
  if (call.blockId !== undefined || call.callId === undefined || call.callId === '' || !call.name)
    return;
  call.blockId = call.callId;
  streaming.report?.({
    type: 'stream:tool-call-start',
    toolName: call.name,
    blockId: call.blockId,
  });
  if (call.arguments) {
    streaming.report?.({
      type: 'stream:tool-call-delta',
      toolName: call.name,
      blockId: call.blockId,
      partialArguments: call.arguments,
    });
  }
}

/** Folds one event into the state, reporting progress; throws for an `error` event. */
function readEvent(
  event: OpenAIResponsesStreamEvent,
  state: StreamState,
  streaming: StreamingHandle,
): void {
  const record = readRecord(event);
  switch (event.type) {
    case 'response.output_text.delta': {
      const delta = readString(record['delta']);
      if (delta === undefined || delta === '') return;
      if (streaming.reportPart !== undefined) {
        if (state.textSequence === 0) {
          streaming.reportPart({ type: 'start', partIndex: 0, kind: 'text' });
        }
        state.textSequence += 1;
        streaming.reportPart({
          type: 'delta',
          partIndex: 0,
          sequence: state.textSequence,
          delta: { kind: 'text', text: delta },
        });
      }
      state.text += delta;
      if (streaming.reportPart === undefined) streaming.update(state.text);
      return;
    }
    case 'response.output_item.added': {
      const item = readRecord(record['item']);
      const index = record['output_index'];
      if (item['type'] !== 'function_call' || typeof index !== 'number') return;
      const call = {
        callId: readString(item['call_id']),
        name: readString(item['name']) ?? '',
        arguments: readString(item['arguments']) ?? '',
        blockId: undefined,
      };
      state.pending.set(index, call);
      announceToolCall(streaming, call);
      return;
    }
    case 'response.function_call_arguments.delta': {
      const call = state.pending.get(Number(record['output_index']));
      const delta = readString(record['delta']);
      if (call === undefined || delta === undefined || delta === '') return;
      call.arguments += delta;
      if (call.blockId !== undefined) {
        streaming.report?.({
          type: 'stream:tool-call-delta',
          toolName: call.name,
          blockId: call.blockId,
          partialArguments: call.arguments,
        });
      }
      return;
    }
    case 'response.output_item.done': {
      const item = record['item'];
      const index = record['output_index'];
      if (typeof item !== 'object' || item === null || typeof index !== 'number') return;
      state.done.set(index, item as OutputItem);
      const finished = readRecord(item);
      if (finished['type'] === 'function_call') {
        const call = state.pending.get(index) ?? {
          callId: undefined,
          name: '',
          arguments: '',
          blockId: undefined,
        };
        call.callId ??= readString(finished['call_id']);
        call.name = call.name || (readString(finished['name']) ?? '');
        call.arguments = readString(finished['arguments']) ?? call.arguments;
        state.pending.set(index, call);
        announceToolCall(streaming, call);
      }
      return;
    }
    case 'response.completed':
    case 'response.incomplete':
    case 'response.failed':
      state.terminal = { type: event.type, response: readRecord(record['response']) };
      return;
    case 'error': {
      const code = readString(record['code']);
      const message = readString(record['message']);
      throw new ProviderError({
        provider: PROVIDER,
        cause: event,
        message: `[provider:${PROVIDER}] ${code ?? 'error'}${message === undefined ? '' : `: ${message}`}`,
      });
    }
    default:
      // An event type this adapter does not know carries nothing it needs.
      return;
  }
}

const STATUS_BY_TERMINAL_EVENT: ReadonlyMap<string, string> = new Map([
  ['response.completed', 'completed'],
  ['response.incomplete', 'incomplete'],
  ['response.failed', 'failed'],
]);

/** The finished response a drained stream stands for: terminal event, plus the items that arrived. */
function finishedFromStream(state: StreamState): FinishedResponse | undefined {
  const { terminal } = state;
  if (terminal === undefined) return undefined;
  const { response } = terminal;
  // Items finished on the stream are authoritative; the terminal response's own list is the
  // fallback for a stream that sent none (and may omit the ones already sent).
  const streamed = [...state.done.entries()].toSorted(([a], [b]) => a - b).map(([, item]) => item);
  const finalOutput = Array.isArray(response['output']) ? (response['output'] as OutputItem[]) : [];
  const incomplete = readRecord(response['incomplete_details']);
  return {
    id: readString(response['id']),
    status: readString(response['status']) ?? STATUS_BY_TERMINAL_EVENT.get(terminal.type),
    error: readRecord(response['error']),
    incompleteReason: readString(incomplete['reason']),
    output: state.done.size > 0 ? streamed : finalOutput,
    usage: response['usage'] as OpenAIResponsesUsage | null | undefined,
  };
}

/** What an aborted stream returns: the text and reasoning that arrived, no tool call, no stop check. */
function abortedResponse(
  state: StreamState,
  built: BuiltRequest,
  settings: Settings,
): GenerateResponse {
  const reasoning: JSONValue[] = [];
  for (const [, entry] of [...state.done.entries()].toSorted(([a], [b]) => a - b)) {
    if (entry.type !== 'reasoning') continue;
    const { id: _identifier, ...kept } = readRecord(entry);
    const safe = jsonSafe(kept);
    if (safe !== undefined) reasoning.push(safe);
  }
  return finish(
    { text: state.text, refusal: '', reasoning, toolCalls: [], usage: undefined },
    built,
    settings,
  );
}

/**
 * Creates a StreamingGenerateFunction backed by the OpenAI Responses API.
 *
 * Text deltas reach `streaming.reportPart` (or `update`), and a function call is announced with
 * its `call_id` as block id once its name is known. The result is assembled from the stream's
 * `response.output_item.done` events and its terminal event, and equals the whole response's.
 */
export function createOpenAIResponsesProviderStream(
  options: OpenAIResponsesStreamProviderOptions,
): StreamingGenerateFunction {
  const settings = resolveSettings(options);
  const getClient = clientLoader<OpenAIResponsesStreamingClient>({
    ...options,
    plan: settings.token !== undefined,
  });

  const generate: StreamingGenerateFunction = async (
    context: GenerateContext & { streaming: StreamingHandle },
  ): Promise<GenerateResponse> =>
    streamTurn(context, context.streaming, await getClient(), settings);

  return withBackendDescriptors(generate, descriptorsFor(settings.model, settings.baseURL));
}

/** One streamed request and its result: the stream factory's call, and the plan's whole call. */
async function streamTurn(
  context: GenerateContext,
  streaming: StreamingHandle,
  client: OpenAIResponsesStreamingClient,
  settings: Settings,
): Promise<GenerateResponse> {
  const built = await buildRequest(context, settings, true);
  const requestOptions = await requestOptionsFor(context, settings);
  // Outside the `try` so a failure after a terminal event still reports what the response billed.
  const state: StreamState = {
    text: '',
    textSequence: 0,
    done: new Map(),
    pending: new Map(),
    terminal: undefined,
  };
  try {
    const events = await Promise.resolve(client.responses.create(built.params, requestOptions));
    for await (const event of events) {
      if (context.signal?.aborted) break;
      readEvent(event, state, streaming);
    }
    // An aborted stream is the caller's cancellation, not the provider's verdict.
    const response = context.signal?.aborted
      ? abortedResponse(state, built, settings)
      : interpretStream(state, built, settings);
    const [textPart] = response.parts ?? [];
    if (textPart !== undefined) {
      streaming.reportPart?.({ type: 'complete', partIndex: 0, part: textPart });
    }
    return response;
  } catch (error) {
    if (isProviderContractError(error)) throw error;
    throw wrapFailure(
      error,
      usageOf(state.terminal?.response['usage'] as OpenAIResponsesUsage),
      settings.token !== undefined,
    );
  }
}

function interpretStream(
  state: StreamState,
  built: BuiltRequest,
  settings: Settings,
): GenerateResponse {
  const finished = finishedFromStream(state);
  // A stream cut before its terminal event reports no usage to total, and never runs a call it began.
  if (finished === undefined) {
    throw new ProviderStopError({
      provider: PROVIDER,
      stop: 'no-terminal-signal',
      rawStop: undefined,
      usage: undefined,
      toolCallCount: state.pending.size,
    });
  }
  return interpretResponse(finished, built, settings);
}
