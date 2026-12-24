import type { ToolCallInput } from 'armorer/protocol';
import { toOpenAIMessagesGrouped } from 'conversationalist';

import {
  mapOpenAIMessage,
  mergeAssembledField,
  parseFunctionToolCalls,
  toOpenAIResponseFormat,
  toOpenAIToolChoice,
  type OpenAIChatCompletion,
  type OpenAIClient,
  type OpenAIStreamingClient,
} from '@lostgradient/operative-openai';
import type {
  BackendDescriptor,
  Effort,
  GenerateContext,
  GenerateFunction,
  GenerateResponse,
  StreamingGenerateFunction,
  StreamingHandle,
} from '@lostgradient/operative/provider-kit';
import {
  concatenateTextParts,
  ProviderContractError,
  ProviderError,
  resolveCommonParameters,
  ToolCallParseError,
  withBackendDescriptors,
  withInputLineage,
} from '@lostgradient/operative/provider-kit';
import {
  assertOpenRouterStop,
  bodyErrorToProviderError,
  choiceErrorOf,
  markRefusalsNotRetryable,
  OpenRouterUnsentRequestError,
  toOpenRouterError,
  toZeroDataRetentionError,
  type OpenRouterUnsentReason,
} from './openrouter-errors.ts';
import {
  OPENROUTER_BASE_URL,
  requiresZeroDataRetention,
  type OpenRouterChatCompletion,
  type OpenRouterChatCompletionChunk,
  type OpenRouterChatCompletionCreateRequest,
  type OpenRouterProviderOptions,
} from './openrouter-types.ts';
import { buildOpenRouterUsage } from './openrouter-usage.ts';
import {
  carriesParsedContent,
  refusesZeroDataRetentionModel,
  serverToolNameIn,
} from './openrouter-zero-data-retention-request.ts';

const PROVIDER = 'openrouter';

function responseMetadata(
  response: Pick<OpenRouterChatCompletion, 'id' | 'model' | 'provider'>,
): Record<string, string | null> {
  return {
    id: response.id ?? null,
    model: response.model ?? null,
    provider: response.provider ?? null,
  };
}

type FunctionToolCall = Extract<
  NonNullable<
    NonNullable<NonNullable<OpenAIChatCompletion['choices']>[number]>['message']['tool_calls']
  >[number],
  { type: 'function' }
>;

/** A `custom` tool call has no mapping: the response fails typed, with its usage. */
function customToolCallError(index: number, usage: GenerateResponse['usage']) {
  return new ProviderContractError({
    provider: PROVIDER,
    reason: 'unlisted-block',
    blockType: 'custom_tool_call',
    partIndex: index,
    usage,
    // Both paths refuse it only after the finish reason was checked.
    stopSeen: true,
  });
}

/** Narrows a response's tool calls to function entries; a `custom` call fails typed, with usage. */
function requireFunctionToolCalls(
  toolCalls: NonNullable<
    NonNullable<OpenAIChatCompletion['choices']>[number]
  >['message']['tool_calls'],
  usage: GenerateResponse['usage'],
): FunctionToolCall[] | undefined {
  if (!toolCalls) return undefined;
  const functionCalls: FunctionToolCall[] = [];
  for (const [index, call] of toolCalls.entries()) {
    if (call.type !== 'function') throw customToolCallError(index, usage);
    functionCalls.push(call);
  }
  return functionCalls;
}

/**
 * Fails typed for output the adapter cannot map. `mapOpenAIMessage` raises the same error under
 * the `openai` name, so the check runs first and raises it under this provider's.
 */
function assertMappable(message: Record<string, unknown>, usage: GenerateResponse['usage']): void {
  for (const field of ['audio', 'function_call'] as const) {
    const value = message[field];
    if (value !== undefined && value !== null) {
      throw new ProviderContractError({
        provider: PROVIDER,
        reason: 'unlisted-block',
        blockType: field,
        partIndex: 0,
        usage,
        stopSeen: true,
      });
    }
  }
}

/** The upstream provider's own finish reason OpenRouter passes beside its normalized one. */
function nativeFinishReasonOf(choice: object | undefined): string | undefined {
  if (choice === undefined || !Object.hasOwn(choice, 'native_finish_reason')) return undefined;
  const value = (choice as Record<string, unknown>)['native_finish_reason'];
  return typeof value === 'string' ? value : undefined;
}

type PendingToolCall = {
  id?: string | undefined;
  name: string;
  arguments: string;
  blockId: string | undefined;
};

/** What both factories share: the model, the rows it reads, the client, and the request they build. */
function prepare<Client extends OpenAIClient | OpenAIStreamingClient>(
  callerOptions: Omit<OpenRouterProviderOptions, 'client'> & { client?: Client | undefined },
) {
  // Read by property, not from the snapshot: a spread drops an inherited `zdr` or a prototype
  // getter, and the request would then go without the flag.
  const zdr = requiresZeroDataRetention(callerOptions.zdr);
  // A snapshot: the options object is the caller's, and the request is built after an `await`.
  const options = { ...callerOptions };
  const providerRoute =
    options.providerRoute === undefined
      ? undefined
      : {
          name: options.providerRoute.name,
          requireParameters: options.providerRoute.requireParameters,
        };
  const model = options.model;
  const common = resolveCommonParameters(options);
  const rows: readonly BackendDescriptor[] = (options.rows ?? []).filter(
    (row) => row.provider === PROVIDER && row.model === model,
  );
  const takesReasoning = rows.some((row) => row.effort.nativeMapping === 'native');
  const dataCollection = !zdr && options.dataCollection === 'allow' ? 'allow' : 'deny';
  let clientPromise: Promise<Client> | undefined;

  function getClient(): Promise<Client> {
    if (options.client) return Promise.resolve(options.client);
    const { apiKey } = options;
    if (apiKey === undefined || apiKey === '') {
      // Never let the SDK fall back to `OPENAI_API_KEY`: that would send an OpenAI key to OpenRouter.
      return Promise.reject(
        new ProviderError({
          provider: PROVIDER,
          cause: new Error('no OpenRouter API key was configured'),
          statusCode: 401,
        }),
      );
    }
    clientPromise ??= import('openai').then((module) => {
      const OpenAI = module.default ?? module.OpenAI;
      // `organization` and `project` are set so the SDK's environment fallbacks never attach an
      // OpenAI organization or project header to a request bound for OpenRouter.
      const fetch = zdr ? markRefusalsNotRetryable(options.fetch) : options.fetch;
      return new OpenAI({
        apiKey,
        baseURL: OPENROUTER_BASE_URL,
        organization: null,
        project: null,
        ...(fetch === undefined ? {} : { fetch }),
      }) as unknown as Client;
    });
    return clientPromise;
  }

  /** The tier to send: the step's steered effort, else the configured one, and only for a model whose row takes reasoning. */
  function effortFor(context: GenerateContext): Effort | undefined {
    const requested = context.steering?.effort ?? options.effort;
    return takesReasoning ? requested : undefined;
  }

  function unsent(reason: OpenRouterUnsentReason, detail?: string) {
    return new OpenRouterUnsentRequestError({ model, reason, detail });
  }

  async function buildRequest(context: GenerateContext, stepEffort: Effort | undefined) {
    if (zdr && refusesZeroDataRetentionModel(model)) throw unsent('model');
    const { messages, lineage } = toOpenAIMessagesGrouped(context.conversation.current, {
      sources: context.resolvedSources,
    });
    const tools = await context.toolbox.toOpenAITools();
    const hasTools = tools.length > 0;
    if (zdr) {
      if (carriesParsedContent(messages)) throw unsent('document');
      const serverTool = options.toolChoice === 'none' ? undefined : serverToolNameIn(tools);
      if (serverTool !== undefined) throw unsent('tool-name', serverTool);
    }
    const params: OpenRouterChatCompletionCreateRequest = {
      model,
      messages,
      provider: { data_collection: dataCollection, ...(zdr ? { zdr: true } : {}) },
    };
    // An account can turn web search on by default, which `zdr` does not reach:
    // https://openrouter.ai/docs/guides/features/plugins
    if (zdr) params.plugins = [{ id: 'web', enabled: false }];
    if (providerRoute !== undefined) {
      params.provider.order = [providerRoute.name];
      params.provider.allow_fallbacks = false;
      if (providerRoute.requireParameters === true) {
        params.provider.require_parameters = true;
      }
    }
    const maximumTokens = context.maximumTokens ?? common.maximumTokens;
    if (maximumTokens !== undefined) params['max_tokens'] = maximumTokens;
    if (stepEffort !== undefined) params.reasoning = { effort: stepEffort };
    if (hasTools && options.toolChoice !== 'none') params['tools'] = tools;
    if (hasTools && options.toolChoice && options.toolChoice !== 'none') {
      params['tool_choice'] = toOpenAIToolChoice(options.toolChoice);
    }
    const responseFormat = options.responseFormat ?? context.responseFormat;
    if (responseFormat) {
      const adapted = toOpenAIResponseFormat(responseFormat);
      if (adapted !== undefined) params['response_format'] = adapted;
    }
    // A zero-data-retention endpoint that ignores the response format would answer in free text.
    if (zdr && params['response_format'] !== undefined) params.provider.require_parameters = true;
    if (options.requestMetadata) params['metadata'] = options.requestMetadata;
    if (common.temperature !== undefined) params['temperature'] = common.temperature;
    if (common.topP !== undefined) params['top_p'] = common.topP;
    if (common.stopSequences) params['stop'] = common.stopSequences;
    return { params, lineage };
  }

  /** The error either factory throws. Only a zero-data-retention caller gets the refusal's own type. */
  function toRequestError(error: unknown, usage: GenerateResponse['usage'] | undefined) {
    const providerError = toOpenRouterError(error, usage);
    return zdr ? toZeroDataRetentionError(providerError, model) : providerError;
  }

  return { model, rows, getClient, effortFor, buildRequest, toRequestError };
}

/**
 * Creates a GenerateFunction backed by OpenRouter's Chat Completions endpoint.
 *
 * The model ID goes to OpenRouter verbatim (`anthropic/claude-sonnet-4.5`,
 * `meta-llama/llama-3.3-70b-instruct:free`), with a `provider.data_collection` policy that
 * defaults to `deny`. The tier of an effort goes as `reasoning: { effort }` when the model's row
 * in `options.rows` takes reasoning, and `effectiveEffort` reports the tier sent or `'none'`.
 * With no injected `client`, the OpenAI SDK loads on first call and is aimed at OpenRouter with
 * `options.apiKey`.
 */
export function createOpenRouterProvider(options: OpenRouterProviderOptions): GenerateFunction {
  const { model, rows, getClient, effortFor, buildRequest, toRequestError } = prepare(options);

  const generate: GenerateFunction = async (
    context: GenerateContext,
  ): Promise<GenerateResponse> => {
    const stepEffort = effortFor(context);
    // Outside the `try` so any failure after the body arrived reports what it billed.
    let usage: GenerateResponse['usage'] | undefined;
    try {
      // The request first: it reads the caller's conversation and toolbox, before any other await.
      const { params, lineage } = await buildRequest(context, stepEffort);
      const client = await getClient();
      // The signal goes in the SDK's request options, never the body.
      const requestOptions = context.signal ? { signal: context.signal } : undefined;
      const response: OpenRouterChatCompletion = await client.chat.completions.create(
        params,
        requestOptions,
      );
      usage = response.usage ? buildOpenRouterUsage(response.usage) : undefined;
      if (response.error) throw bodyErrorToProviderError(response.error, usage);

      const choice = response.choices?.[0];
      // An upstream failure OpenRouter reports on the choice is a failed request, however much
      // content came with it; a numeric code stays the status, so a 502 stays retryable.
      const choiceError = choiceErrorOf(choice);
      if (choiceError !== undefined) throw bodyErrorToProviderError(choiceError, usage);
      // A response that did not end normally (capped, filtered, refused, errored, unrecognized or
      // unfinished) is cut short or untrusted, so none of it is returned for the loop to commit or
      // execute.
      assertOpenRouterStop({
        finishReason: choice?.finish_reason,
        nativeFinishReason: nativeFinishReasonOf(choice),
        responseId: response.id,
        refusal: choice?.message?.refusal,
        content: choice?.message?.content,
        usage,
        toolCallCount: choice?.message?.tool_calls?.length ?? 0,
      });
      // A choice that ended normally with no message is not an answer.
      if (!choice?.message) {
        throw new ProviderError({
          provider: PROVIDER,
          cause: undefined,
          message: `[provider:${PROVIDER}] the response choice carried no message`,
          usage,
        });
      }
      const message: Record<string, unknown> = choice.message;
      assertMappable(message, usage);
      // Every message field is a part, metadata or a typed error: nothing the model returned vanishes.
      const mapped = mapOpenAIMessage(message, usage);
      const toolCalls = parseFunctionToolCalls(
        requireFunctionToolCalls(choice.message.tool_calls, usage),
        {
          provider: PROVIDER,
          usage,
        },
      );
      return withInputLineage(
        {
          content: concatenateTextParts(mapped.parts),
          parts: mapped.parts,
          toolCalls,
          usage,
          metadata: {
            ...mapped.metadata,
            effectiveModel: model,
            effectiveEffort: stepEffort ?? 'none',
            providerResponse: responseMetadata(response),
          },
        },
        lineage,
      );
    } catch (error) {
      throw toRequestError(error, usage);
    }
  };

  return withBackendDescriptors(generate, rows);
}

/**
 * Creates a StreamingGenerateFunction backed by OpenRouter's Chat Completions endpoint.
 *
 * It shares {@link createOpenRouterProvider}'s request. No `stream_options` is sent, because
 * OpenRouter always reports usage, and usage and cost are read from whichever chunk carries them,
 * the last text chunk included.
 */
export function createOpenRouterProviderStream(
  options: Omit<OpenRouterProviderOptions, 'client'> & {
    client?: OpenAIStreamingClient | undefined;
  },
): StreamingGenerateFunction {
  const { model, rows, getClient, effortFor, buildRequest, toRequestError } = prepare(options);

  const generate: StreamingGenerateFunction = async (
    context: GenerateContext & { streaming: StreamingHandle },
  ): Promise<GenerateResponse> => {
    const stepEffort = effortFor(context);
    const { streaming } = context;
    // Outside the `try` so a failure after a usage chunk still reports what the response billed.
    let usage: GenerateResponse['usage'] | undefined;
    try {
      // The request first: it reads the caller's conversation and toolbox, before any other await.
      const { params, lineage } = await buildRequest(context, stepEffort);
      const client = await getClient();
      params['stream'] = true;
      // See createOpenRouterProvider: request options, not the body, so an abort closes the stream.
      const requestOptions = context.signal ? { signal: context.signal } : undefined;
      const stream = (await Promise.resolve(
        client.chat.completions.create(params, requestOptions),
      )) as AsyncIterable<OpenRouterChatCompletionChunk>;

      let accumulatedText = '';
      let responseIdentity: Pick<OpenRouterChatCompletion, 'id' | 'model' | 'provider'> = {};
      // The assistant message as the deltas assemble it; mapped by the same table as a whole
      // completion once the stream has drained, so the two modes cannot disagree.
      const assembled: Record<string, unknown> = {};
      let textSequence = 0;
      const pendingToolCalls = new Map<number, PendingToolCall>();
      const customToolCallIndexes = new Set<number>();
      let finishReason: string | undefined;
      let nativeFinishReason: string | undefined;
      // An `error` a chunk's choice carried; thrown once the stream has drained and usage is known.
      let choiceError: ReturnType<typeof choiceErrorOf>;

      for await (const chunk of stream) {
        responseIdentity = {
          id: chunk.id ?? responseIdentity.id,
          model: chunk.model ?? responseIdentity.model,
          provider: chunk.provider ?? responseIdentity.provider,
        };
        if (context.signal?.aborted) break;
        if (chunk.error) throw bodyErrorToProviderError(chunk.error, usage);
        const choice = chunk.choices?.[0];

        if (choice) {
          choiceError = choiceErrorOf(choice) ?? choiceError;
          if (choice.finish_reason) {
            finishReason = choice.finish_reason;
            nativeFinishReason = nativeFinishReasonOf(choice) ?? nativeFinishReason;
          }
          const text = choice.delta.content;
          if (text != null && text !== '') {
            if (streaming.reportPart !== undefined) {
              if (textSequence === 0) {
                streaming.reportPart({ type: 'start', partIndex: 0, kind: 'text' });
              }
              textSequence += 1;
              streaming.reportPart({
                type: 'delta',
                partIndex: 0,
                sequence: textSequence,
                delta: { kind: 'text', text },
              });
            }
            accumulatedText += text;
            if (streaming.reportPart === undefined) streaming.update(accumulatedText);
          }
          // Every other delta field except tool calls and `role` joins the assembled message.
          for (const [field, value] of Object.entries(choice.delta)) {
            if (field === 'content' || field === 'tool_calls' || field === 'role') continue;
            if (value === undefined || value === null) continue;
            mergeAssembledField(assembled, field, value);
          }

          for (const toolCallDelta of choice.delta.tool_calls ?? []) {
            // A custom tool call has no mapping: remember it and fail the response once it has
            // drained and its usage is known, never returning it as a nameless function call.
            if (
              toolCallDelta.type === 'custom' ||
              toolCallDelta.custom !== undefined ||
              customToolCallIndexes.has(toolCallDelta.index)
            ) {
              customToolCallIndexes.add(toolCallDelta.index);
              continue;
            }
            let pending = pendingToolCalls.get(toolCallDelta.index);
            if (!pending) {
              pending = {
                id: toolCallDelta.id,
                name: toolCallDelta.function?.name ?? '',
                arguments: '',
                blockId: undefined,
              };
              pendingToolCalls.set(toolCallDelta.index, pending);
            } else {
              // `id` and `function.name` are optional on every delta: take them from whichever
              // chunk carries them.
              if (pending.id === undefined) pending.id = toolCallDelta.id;
              if (!pending.name && toolCallDelta.function?.name) {
                pending.name = toolCallDelta.function.name;
              }
            }
            const argumentsFragment = toolCallDelta.function?.arguments;
            if (argumentsFragment) pending.arguments += argumentsFragment;

            // The live start waits for both the name and the provider's id, which becomes the
            // block id: it is the only identity the resolved response can correlate with.
            let justStarted = false;
            if (pending.blockId === undefined && pending.name && pending.id !== undefined) {
              pending.blockId = pending.id;
              justStarted = true;
              streaming.report?.({
                type: 'stream:tool-call-start',
                toolName: pending.name,
                blockId: pending.blockId,
              });
            }
            if (
              pending.blockId !== undefined &&
              (argumentsFragment || justStarted) &&
              pending.arguments
            ) {
              streaming.report?.({
                type: 'stream:tool-call-delta',
                toolName: pending.name,
                blockId: pending.blockId,
                partialArguments: pending.arguments,
              });
            }
          }
        }

        // The usage can arrive on a chunk that also carries a choice.
        if (chunk.usage) usage = buildOpenRouterUsage(chunk.usage);
      }

      // An aborted stream is the caller's cancellation, not the provider's verdict.
      if (!context.signal?.aborted) {
        if (choiceError !== undefined) throw bodyErrorToProviderError(choiceError, usage);
        // A stream that ended abnormally is discarded whole, before any of its tool-call arguments
        // is parsed: a capped stream's are cut short by the limit, not malformed. A stream that
        // never delivered a `finish_reason` was cut off, and ends the same way.
        assertOpenRouterStop({
          finishReason,
          nativeFinishReason,
          responseId: responseIdentity.id,
          refusal: assembled['refusal'],
          content: accumulatedText,
          usage,
          toolCallCount: pendingToolCalls.size + customToolCallIndexes.size,
        });
        const [firstCustom] = customToolCallIndexes;
        if (firstCustom !== undefined) throw customToolCallError(firstCustom, usage);
      }

      // An aborted stream's arguments are caller-truncated, not model-malformed: never parsed.
      const toolCalls: ToolCallInput[] = [];
      if (!context.signal?.aborted) {
        for (const pending of pendingToolCalls.values()) {
          let parsedArguments: unknown;
          if (pending.arguments) {
            try {
              parsedArguments = JSON.parse(pending.arguments) as unknown;
            } catch (parseError) {
              throw new ToolCallParseError({
                provider: PROVIDER,
                toolName: pending.name,
                toolCallId: pending.id,
                rawArguments: pending.arguments,
                cause: parseError,
                usage,
              });
            }
          }
          toolCalls.push({ id: pending.id, name: pending.name, arguments: parsedArguments });
        }
      }

      const message = { ...assembled, content: accumulatedText };
      assertMappable(message, usage);
      const mapped = mapOpenAIMessage(message, usage);
      const [textPart] = mapped.parts;
      if (textPart !== undefined) {
        streaming.reportPart?.({ type: 'complete', partIndex: 0, part: textPart });
      }
      return withInputLineage(
        {
          content: concatenateTextParts(mapped.parts),
          parts: mapped.parts,
          toolCalls,
          usage,
          metadata: {
            ...mapped.metadata,
            effectiveModel: model,
            effectiveEffort: stepEffort ?? 'none',
            providerResponse: responseMetadata(responseIdentity),
          },
        },
        lineage,
      );
    } catch (error) {
      throw toRequestError(error, usage);
    }
  };

  return withBackendDescriptors(generate, rows);
}
