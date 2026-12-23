import type { ToolCallInput } from 'armorer/protocol';
import { toOpenAIMessagesGrouped } from 'conversationalist';

import type {
  GenerateContext,
  GenerateFunction,
  GenerateResponse,
  StreamingGenerateFunction,
  StreamingHandle,
} from '@lostgradient/operative/provider-kit';
import {
  concatenateTextParts,
  isProviderContractError,
  ProviderContractError,
  ProviderError,
  resolveCommonParameters,
  ToolCallParseError,
  unstatedCounts,
  withBackendDescriptors,
  withInputLineage,
} from '@lostgradient/operative/provider-kit';
import { openAIRows, resolveOpenAIEffort, resolveOpenAIModel } from './openai-catalog.ts';
import { OpenAIOutputLimitError, OUTPUT_LIMIT_FINISH_REASON } from './openai-errors.ts';
import { mapOpenAIMessage, mergeAssembledField } from './openai-parts.ts';
import { toOpenAIResponseFormat } from './openai-response-format.ts';
import { assertChatCompletionsStop } from './openai-stop.ts';
import { parseFunctionToolCalls } from './openai-tool-calls.ts';
import { toOpenAIToolChoice } from './openai-tool-choice.ts';
import type {
  OpenAIChatCompletion,
  OpenAIChatCompletionCreateRequest,
  OpenAIClient,
  OpenAIProviderOptions,
  OpenAIStreamingClient,
} from './openai-types.ts';

type OpenAIToolCallEntries = NonNullable<
  NonNullable<NonNullable<OpenAIChatCompletion['choices']>[number]>['message']['tool_calls']
>;

/** The error for a `custom` tool call: no mapping exists, so the response fails typed, with its usage. */
function customToolCallError(index: number, usage: GenerateResponse['usage']) {
  return new ProviderContractError({
    provider: 'openai',
    reason: 'unlisted-block',
    blockType: 'custom_tool_call',
    partIndex: index,
    usage,
    // Both paths refuse it only after the finish reason was checked.
    stopSeen: true,
  });
}

/**
 * Narrow a non-streaming response's tool calls to function entries. A `type: 'custom'` entry has
 * no `function` and no mapping, so the response fails typed with its usage, as the streamed path
 * does, and no nameless call is returned.
 */
function requireFunctionToolCalls(
  toolCalls: OpenAIToolCallEntries | undefined,
  usage: GenerateResponse['usage'],
) {
  if (!toolCalls) return undefined;
  const functionCalls: Array<Extract<OpenAIToolCallEntries[number], { type: 'function' }>> = [];
  for (const [index, call] of toolCalls.entries()) {
    if (call.type !== 'function') throw customToolCallError(index, usage);
    functionCalls.push(call);
  }
  return functionCalls;
}

/**
 * Fails typed unless a response ended normally, before any of its text or tool calls is returned.
 * Both factories call it once per response. The output limit keeps {@link OpenAIOutputLimitError}
 * (COR-3028); every other abnormal end, a refusal included, is the shared stop error.
 */
function assertOpenAIStop(options: {
  finishReason: string | null | undefined;
  responseId: string | undefined;
  refusal: unknown;
  content: unknown;
  usage: GenerateResponse['usage'];
  toolCallCount: number;
}): void {
  const { finishReason, responseId, refusal, content, usage, toolCallCount } = options;
  if (finishReason === OUTPUT_LIMIT_FINISH_REASON) {
    throw new OpenAIOutputLimitError({ usage, responseId, toolCallCount });
  }
  assertChatCompletionsStop({
    provider: 'openai',
    finishReason,
    refusal,
    content,
    usage,
    toolCallCount,
  });
}

/**
 * Build a provider-neutral {@link TokenUsage} from an OpenAI `usage` payload.
 *
 * OpenAI's `prompt_tokens` INCLUDES cached tokens — `prompt_tokens_details.
 * cached_tokens` is a subset of it, not a disjoint bucket like Anthropic's
 * cache fields. To keep `TokenUsage.prompt` meaning "fresh, non-cached input"
 * across providers, cached tokens are subtracted out of `prompt` here.
 * `cacheReadTokens` is only set when the API actually reported the field —
 * never fabricated as `0`. The SDK also types `cache_write_tokens`, which this
 * adapter does not map, so `cacheCreationTokens` is always absent and any
 * written tokens stay in `prompt`.
 *
 * `prompt` is clamped at `0`: a malformed or inconsistent response (e.g.
 * `cached_tokens` exceeding `prompt_tokens`, or `prompt_tokens` missing while
 * `cached_tokens` is present) must never surface as a negative prompt count,
 * which would violate `TokenUsage`'s non-negative contract and corrupt any
 * downstream cost estimate.
 */
function buildOpenAIUsage(
  usage: NonNullable<OpenAIChatCompletion['usage']>,
): GenerateResponse['usage'] {
  const promptTokens = usage.prompt_tokens ?? 0;
  const cachedTokens = usage.prompt_tokens_details?.cached_tokens;
  return {
    prompt: cachedTokens !== undefined ? Math.max(promptTokens - cachedTokens, 0) : promptTokens,
    completion: usage.completion_tokens ?? 0,
    total: usage.total_tokens ?? promptTokens + (usage.completion_tokens ?? 0),
    ...unstatedCounts(usage.prompt_tokens, usage.completion_tokens, usage.total_tokens),
    ...(cachedTokens !== undefined ? { cacheReadTokens: cachedTokens } : {}),
  };
}

/**
 * The single `BackendDescriptor` (AB-64 AC2) matching `model` on the
 * `'chat.completions'` endpoint, from the static seed catalog — zero or one
 * entries, never fabricated. `baseURL` is threaded through so a custom
 * endpoint reads as `endpointAmbiguous` and reports no descriptor for a
 * `chat.completions`-shaped model that may not really be OpenAI's own,
 * exactly as `createModelCatalog`'s own `endpointAmbiguous` rule already
 * does for `getProviderCapabilities`.
 */
function openAIDescriptorsFor(model: string, baseURL: string | undefined) {
  return openAIRows({ baseURL }).filter(
    (descriptor) => descriptor.provider === 'openai' && descriptor.model === model,
  );
}

/**
 * Creates a GenerateFunction backed by the OpenAI Chat Completions API.
 *
 * When no `client` is provided, dynamically imports `openai`
 * and constructs one using `apiKey` or the `OPENAI_API_KEY` env var.
 * The optional `baseURL` enables LM Studio, Ollama, Groq, etc.
 *
 * Note: "Provider" here is distinct from the Vercel AI SDK's concept of
 * "provider". This factory returns a `GenerateFunction` — a plain async
 * function that produces a `GenerateResponse` — not an SDK provider object.
 */
export function createOpenAIProvider(options: OpenAIProviderOptions): GenerateFunction {
  const { baseURL } = options;
  const resolvedModel = resolveOpenAIModel(options.model);
  const resolvedEffort = options.effort
    ? resolveOpenAIEffort(options.effort, resolvedModel)
    : undefined;
  const common = resolveCommonParameters(options);
  let clientPromise: Promise<OpenAIClient> | undefined;

  function getClient(): Promise<OpenAIClient> {
    if (options.client) return Promise.resolve(options.client);
    if (!clientPromise) {
      clientPromise = import('openai').then((module) => {
        const OpenAI = module.default ?? module.OpenAI;
        const clientOptions: Record<string, unknown> = {};
        if (options.apiKey) clientOptions['apiKey'] = options.apiKey;
        if (baseURL) clientOptions['baseURL'] = baseURL;
        return new OpenAI(clientOptions);
      });
    }
    return clientPromise;
  }

  const generate: GenerateFunction = async (
    context: GenerateContext,
  ): Promise<GenerateResponse> => {
    // The step's steered effort, read per call (COR-1935), not the construction-time one. A model
    // that takes no `reasoning_effort` resolves it to `undefined`: the parameter is omitted, and
    // the response's `effectiveEffort` says `'none'`.
    const stepEffort =
      context.steering?.effort === undefined
        ? resolvedEffort
        : resolveOpenAIEffort(context.steering.effort, resolvedModel);
    const client = await getClient();
    const { messages, lineage } = toOpenAIMessagesGrouped(context.conversation.current, {
      sources: context.resolvedSources,
    });
    const tools = await context.toolbox.toOpenAITools();
    const hasTools = tools.length > 0;

    const params: OpenAIChatCompletionCreateRequest = {
      model: resolvedModel,
      messages,
    };

    const effectiveMaxTokens = context.maximumTokens ?? common.maximumTokens;
    if (effectiveMaxTokens !== undefined) params['max_tokens'] = effectiveMaxTokens;
    if (stepEffort !== undefined) params['reasoning_effort'] = stepEffort;
    if (hasTools && options.toolChoice !== 'none') params['tools'] = tools;
    if (hasTools && options.toolChoice && options.toolChoice !== 'none')
      params['tool_choice'] = toOpenAIToolChoice(options.toolChoice);
    // Construction-time `options.responseFormat` (an explicit caller
    // override) wins when set; otherwise fall back to the per-run
    // `context.responseFormat` the loop derives from `RunOptions.output`
    // (AB-18), so a run's `output` schema reaches the wire without every
    // caller having to re-derive and pass it at provider construction.
    const responseFormat = options.responseFormat ?? context.responseFormat;
    if (responseFormat) {
      const adapted = toOpenAIResponseFormat(responseFormat);
      if (adapted !== undefined) params['response_format'] = adapted;
    }
    if (options.requestMetadata) params['metadata'] = options.requestMetadata;
    if (common.temperature !== undefined) params['temperature'] = common.temperature;
    if (common.topP !== undefined) params['top_p'] = common.topP;
    if (common.stopSequences) params['stop'] = common.stopSequences;
    // The signal goes in the SDK's request options, never the body — a body
    // `signal` is serialized away and the request outlives `run.abort()`.
    const requestOptions = context.signal ? { signal: context.signal } : undefined;

    // Outside the `try` so any failure after the body arrived reports what it billed.
    let usage: GenerateResponse['usage'] | undefined;
    try {
      const response = await client.chat.completions.create(params, requestOptions);

      usage = response.usage ? buildOpenAIUsage(response.usage) : undefined;
      // A 200 body can carry an error in place of a completion (compatible endpoints and gateways
      // do); it fails as the vendor's own error, with the message it gave.
      if (response.error) {
        const code = Number(response.error.code ?? Number.NaN);
        throw new ProviderError({
          provider: 'openai',
          cause: response.error,
          message: `[provider:openai] ${response.error.message ?? 'The endpoint returned an error'}`,
          statusCode: Number.isInteger(code) ? code : undefined,
          usage,
        });
      }
      const choice = response.choices?.[0];
      // The wire can omit what the type promises.
      const message: NonNullable<typeof choice>['message'] | undefined = choice?.message;
      // A response that did not end normally is discarded whole: its text may be cut short and its
      // tool calls may carry cut-off arguments, so none of it is returned or executed.
      assertOpenAIStop({
        finishReason: choice?.finish_reason,
        responseId: response.id,
        refusal: message?.refusal,
        content: message?.content,
        usage,
        toolCallCount: message?.tool_calls?.length ?? 0,
      });
      // A choice that ended normally with no message is not an answer.
      if (!message) {
        throw new ProviderError({
          provider: 'openai',
          cause: undefined,
          message: '[provider:openai] the response choice carried no message',
          usage,
        });
      }
      // Every message field is a part, metadata or a typed error: nothing the model returned vanishes.
      const mapped = mapOpenAIMessage(message, usage);
      const content = concatenateTextParts(mapped.parts);
      const toolCalls = parseFunctionToolCalls(
        requireFunctionToolCalls(message.tool_calls, usage),
        {
          provider: 'openai',
          usage,
        },
      );

      return withInputLineage(
        {
          content,
          parts: mapped.parts,
          toolCalls,
          usage,
          metadata: {
            ...mapped.metadata,
            effectiveModel: resolvedModel,
            effectiveEffort: stepEffort ?? 'none',
          },
        },
        lineage,
      );
    } catch (error) {
      if (error instanceof ProviderError || isProviderContractError(error)) throw error;
      throw new ProviderError({ provider: 'openai', cause: error, usage });
    }
  };

  return withBackendDescriptors(generate, openAIDescriptorsFor(resolvedModel, baseURL));
}

/**
 * Creates a StreamingGenerateFunction backed by the OpenAI Chat Completions API.
 *
 * Streams chunks from the API, progressively calling `streaming.update`
 * with accumulated text and collecting tool call fragments into complete
 * ToolCallInput objects.
 *
 * When no `client` is provided, dynamically imports `openai`
 * and constructs one using `apiKey` or the `OPENAI_API_KEY` env var.
 * The optional `baseURL` enables LM Studio, Ollama, Groq, etc.
 */
export function createOpenAIProviderStream(
  options: Omit<OpenAIProviderOptions, 'client'> & { client?: OpenAIStreamingClient | undefined },
): StreamingGenerateFunction {
  const { baseURL } = options;
  const resolvedModel = resolveOpenAIModel(options.model);
  const resolvedEffort = options.effort
    ? resolveOpenAIEffort(options.effort, resolvedModel)
    : undefined;
  const common = resolveCommonParameters(options);
  let clientPromise: Promise<OpenAIStreamingClient> | undefined;

  function getClient(): Promise<OpenAIStreamingClient> {
    if (options.client) return Promise.resolve(options.client);
    if (!clientPromise) {
      clientPromise = import('openai').then((module) => {
        const OpenAI = module.default ?? module.OpenAI;
        const clientOptions: Record<string, unknown> = {};
        if (options.apiKey) clientOptions['apiKey'] = options.apiKey;
        if (baseURL) clientOptions['baseURL'] = baseURL;
        return new OpenAI(clientOptions);
      });
    }
    return clientPromise;
  }

  const generate: StreamingGenerateFunction = async (
    context: GenerateContext & { streaming: StreamingHandle },
  ): Promise<GenerateResponse> => {
    // The step's steered effort, read per call (COR-1935), not the construction-time one. A model
    // that takes no `reasoning_effort` resolves it to `undefined`: the parameter is omitted, and
    // the response's `effectiveEffort` says `'none'`.
    const stepEffort =
      context.steering?.effort === undefined
        ? resolvedEffort
        : resolveOpenAIEffort(context.steering.effort, resolvedModel);
    const client = await getClient();
    const { streaming } = context;
    const { messages, lineage } = toOpenAIMessagesGrouped(context.conversation.current, {
      sources: context.resolvedSources,
    });
    const tools = await context.toolbox.toOpenAITools();
    const hasTools = tools.length > 0;

    const params: OpenAIChatCompletionCreateRequest = {
      model: resolvedModel,
      messages,
      stream: true,
      stream_options: { include_usage: true },
    };

    const effectiveMaxTokensStream = context.maximumTokens ?? common.maximumTokens;
    if (effectiveMaxTokensStream !== undefined) params['max_tokens'] = effectiveMaxTokensStream;
    if (stepEffort !== undefined) params['reasoning_effort'] = stepEffort;
    if (hasTools && options.toolChoice !== 'none') params['tools'] = tools;
    if (hasTools && options.toolChoice && options.toolChoice !== 'none')
      params['tool_choice'] = toOpenAIToolChoice(options.toolChoice);
    // Construction-time `options.responseFormat` (an explicit caller
    // override) wins when set; otherwise fall back to the per-run
    // `context.responseFormat` the loop derives from `RunOptions.output`
    // (AB-18), so a run's `output` schema reaches the wire without every
    // caller having to re-derive and pass it at provider construction.
    const responseFormat = options.responseFormat ?? context.responseFormat;
    if (responseFormat) {
      const adapted = toOpenAIResponseFormat(responseFormat);
      if (adapted !== undefined) params['response_format'] = adapted;
    }
    if (options.requestMetadata) params['metadata'] = options.requestMetadata;
    if (common.temperature !== undefined) params['temperature'] = common.temperature;
    if (common.topP !== undefined) params['top_p'] = common.topP;
    if (common.stopSequences) params['stop'] = common.stopSequences;
    // See createOpenAIProvider: request options, not the body. This is what
    // lets an abort actually close the streaming connection instead of
    // parking the `for await` below until the model finishes on its own.
    const requestOptions = context.signal ? { signal: context.signal } : undefined;

    // Outside the `try` so a failure after a usage chunk still reports what the response billed.
    let usage: GenerateResponse['usage'] | undefined;
    try {
      // Await handles both sync (mock) and async (real SDK APIPromise) returns
      const stream = await Promise.resolve(client.chat.completions.create(params, requestOptions));

      let accumulatedText = '';
      // The assistant message as the deltas assemble it; mapped by the same table as a whole
      // completion once the stream has drained, so the two modes cannot disagree.
      const assembled: Record<string, unknown> = {};
      let textSequence = 0;
      // The last non-null `finish_reason` a chunk carried, and the id every chunk shares.
      let finishReason: string | undefined;
      let responseId: string | undefined;
      const customToolCallIndexes = new Set<number>();

      // Track in-progress tool calls by index. `blockId` is the stable identity
      // carried on the live `stream:tool-call-*` events, so a host can
      // correlate a start with its deltas before the response closes.
      const pendingToolCalls: Map<
        number,
        { id?: string | undefined; name: string; arguments: string; blockId: string | undefined }
      > = new Map();

      for await (const chunk of stream) {
        if (context.signal?.aborted) break;
        if (chunk.id !== undefined) responseId = chunk.id;
        const choice = chunk.choices[0];

        if (choice) {
          if (choice.finish_reason) finishReason = choice.finish_reason;
          // Accumulate text content
          if (choice.delta.content != null && choice.delta.content !== '') {
            if (streaming.reportPart !== undefined) {
              if (textSequence === 0) {
                streaming.reportPart({ type: 'start', partIndex: 0, kind: 'text' });
              }
              textSequence += 1;
              streaming.reportPart({
                type: 'delta',
                partIndex: 0,
                sequence: textSequence,
                delta: { kind: 'text', text: choice.delta.content },
              });
            }
            accumulatedText += choice.delta.content;
            if (streaming.reportPart === undefined) streaming.update(accumulatedText);
          }
          // Every other delta field except tool calls and `role` joins the assembled message:
          // strings concatenate across deltas, anything else keeps its latest value.
          for (const [field, value] of Object.entries(choice.delta)) {
            if (field === 'content' || field === 'tool_calls' || field === 'role') continue;
            if (value === undefined || value === null) continue;
            mergeAssembledField(assembled, field, value);
          }

          // Accumulate tool calls
          if (choice.delta.tool_calls) {
            for (const toolCallDelta of choice.delta.tool_calls) {
              // A custom tool call has no mapping: remember it, and fail the response once it has
              // drained and its usage is known. It is never returned as a nameless function call.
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
                // First chunk for this tool call index
                pending = {
                  id: toolCallDelta.id,
                  name: toolCallDelta.function?.name ?? '',
                  arguments: '',
                  blockId: undefined,
                };
                pendingToolCalls.set(toolCallDelta.index, pending);
              } else {
                // `id` and `function.name` are both optional on every delta, so
                // the chunk that opens an index need not carry them. Take them
                // from whichever later chunk does rather than leaving the call
                // permanently unnamed or id-less.
                if (pending.id === undefined) pending.id = toolCallDelta.id;
                if (!pending.name && toolCallDelta.function?.name) {
                  pending.name = toolCallDelta.function.name;
                }
              }

              // Append arguments fragment. OpenAI may put the first fragment on
              // the same chunk that opens the call, so this runs for the
              // opening chunk too rather than only for continuations.
              const argumentsFragment = toolCallDelta.function?.arguments;
              if (argumentsFragment) pending.arguments += argumentsFragment;

              // Hold the live start until BOTH the name and the provider's id
              // are known, and use that id as the block id.
              //
              // The name, because an event announcing an empty tool is worse
              // than one that arrives a chunk later. The id, because it is the
              // only identity the wrapper can correlate a reported block with:
              // the resolved response carries the provider id (the caller needs
              // it to round-trip tool results), and a block id cannot be
              // re-keyed once consumers have seen it. Publishing a synthesized
              // id here would guarantee those two disagree.
              //
              // Both fields are optional on every delta, so a stream that never
              // supplies an id gets no live events for that call — it is
              // announced by the wrapper's reconstruction once the response
              // resolves, exactly as before this option existed. The real API
              // sends id and name together on a call's first delta, so this
              // costs nothing in practice.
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

              // Emit whenever this chunk carried arguments, and once more at the
              // moment of a deferred start, to flush fragments that arrived on
              // chunks before the name did.
              if (pending.blockId !== undefined && (argumentsFragment || justStarted)) {
                if (pending.arguments) {
                  streaming.report?.({
                    type: 'stream:tool-call-delta',
                    toolName: pending.name,
                    blockId: pending.blockId,
                    partialArguments: pending.arguments,
                  });
                }
              }
            }
          }
        }

        // Extract usage from the final chunk
        if (chunk.usage) {
          usage = buildOpenAIUsage(chunk.usage);
        }
      }

      // A stream that ended abnormally is discarded whole, before its tool-call arguments are
      // parsed: a capped stream's arguments are cut short, not malformed. A stream that never
      // delivered a `finish_reason` was cut off, and ends the same way. The check waits for the
      // drain because the billed usage arrives in a trailing chunk after the finish reason. An
      // aborted stream is the caller's cancellation, not the provider's verdict.
      if (!context.signal?.aborted) {
        assertOpenAIStop({
          finishReason,
          responseId,
          refusal: assembled['refusal'],
          content: accumulatedText,
          usage,
          toolCallCount: pendingToolCalls.size + customToolCallIndexes.size,
        });
        const [firstCustom] = customToolCallIndexes;
        if (firstCustom !== undefined) throw customToolCallError(firstCustom, usage);
      }

      // Build completed tool calls. Skipped entirely when the caller aborted mid-stream:
      // any accumulated arguments fragment is caller-truncated, not model-malformed, so it
      // must never be parsed and misreported as a ToolCallParseError.
      const toolCalls: ToolCallInput[] = [];
      if (!context.signal?.aborted) {
        for (const pending of pendingToolCalls.values()) {
          let parsedArguments: unknown;
          if (pending.arguments) {
            try {
              parsedArguments = JSON.parse(pending.arguments) as unknown;
            } catch (parseError) {
              throw new ToolCallParseError({
                provider: 'openai',
                toolName: pending.name,
                toolCallId: pending.id,
                rawArguments: pending.arguments,
                cause: parseError,
                usage,
              });
            }
          }
          toolCalls.push({
            id: pending.id,
            name: pending.name,
            arguments: parsedArguments,
          });
        }
      }

      // An aborted stream's text is whatever arrived; it maps like any other.
      const mapped = mapOpenAIMessage({ ...assembled, content: accumulatedText }, usage);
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
            effectiveModel: resolvedModel,
            effectiveEffort: stepEffort ?? 'none',
          },
        },
        lineage,
      );
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError({ provider: 'openai', cause: error, usage });
    }
  };

  return withBackendDescriptors(generate, openAIDescriptorsFor(resolvedModel, baseURL));
}
