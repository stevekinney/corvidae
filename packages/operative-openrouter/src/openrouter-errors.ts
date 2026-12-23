import {
  assertChatCompletionsStop,
  classifyChatCompletionsFinishReason,
} from '@lostgradient/operative-openai';
import {
  isProviderContractError,
  ProviderContractError,
  ProviderError,
  type GenerateResponse,
  type ProviderStop,
} from '@lostgradient/operative/provider-kit';
import type { OpenRouterBodyError, OpenRouterFetch } from './openrouter-types.ts';

const PROVIDER = 'openrouter';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function numericStatus(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^\d{3}$/.test(value)) return Number(value);
  return undefined;
}

/**
 * Finds the `{ code, message }` object an OpenRouter failure carries. The SDK's status errors hold
 * the response body's `error` as `error`, and some versions hold the whole body there instead.
 */
function bodyErrorOf(error: unknown): OpenRouterBodyError | undefined {
  if (!isRecord(error)) return undefined;
  for (const candidate of [
    error['error'],
    isRecord(error['error']) ? error['error']['error'] : undefined,
  ]) {
    if (isRecord(candidate) && typeof candidate['message'] === 'string') {
      return candidate;
    }
  }
  return undefined;
}

/**
 * Turns anything a request or a stream threw into a {@link ProviderError} for `openrouter`.
 *
 * The status is the HTTP one the SDK reports, else the numeric `code` of the body's `error`. The
 * message is OpenRouter's own (for example "No endpoints found matching your data policy") when
 * the body carries one, so a caller sees why a request was refused. `ProviderError` decides
 * retryability from the status: 429 retries, and 400, 401, 402 and 404 never do. An error that is
 * already a `ProviderError` passes through untouched.
 */
export function toOpenRouterError(
  error: unknown,
  usage?: GenerateResponse['usage'],
): ProviderError {
  if (error instanceof ProviderError || isProviderContractError(error)) return error;
  const body = bodyErrorOf(error);
  const statusCode =
    (isRecord(error)
      ? (numericStatus(error['status']) ?? numericStatus(error['statusCode']))
      : undefined) ?? numericStatus(body?.code);
  const text = body?.message ?? (error instanceof Error ? error.message : undefined);
  return new ProviderError({
    provider: PROVIDER,
    cause: error,
    statusCode,
    usage,
    ...(text === undefined ? {} : { message: `[provider:${PROVIDER}] ${text}` }),
  });
}

/**
 * The {@link ProviderError} for an `error` OpenRouter returned inside a response, a choice or a
 * stream chunk. A numeric `code` becomes the status, so a 502 stays retryable; `usage` is what the
 * response reported before it failed, which the run still pays for.
 */
export function bodyErrorToProviderError(
  body: OpenRouterBodyError,
  usage?: GenerateResponse['usage'],
): ProviderError {
  return new ProviderError({
    provider: PROVIDER,
    cause: body,
    statusCode: numericStatus(body.code),
    usage,
    message: `[provider:${PROVIDER}] ${body.message ?? 'OpenRouter reported an error'}`,
  });
}

// OpenRouter's refusals when the routing preferences leave no endpoint: "No endpoints found matching
// your data policy (Zero data retention)", "No endpoints available matching your guardrail
// restrictions and data policy", and "No endpoints found that can handle the requested parameters".
// "No endpoints found for <model>" can be an unknown model, so nothing that starts that way matches.
const NO_ELIGIBLE_ENDPOINT =
  /^No endpoints (?:found|available) (?:matching your (?:guardrail restrictions and )?data policy|that can handle the requested parameters)/;

// The 503 that https://openrouter.ai/docs/api_reference/errors-and-debugging documents for a
// request no provider satisfies.
const NO_PROVIDER_FOR_ROUTING =
  /^There is no available model provider that meets your routing requirements/i;

// The `error_type`s of a failure that may pass, from the same page's "Typed Error Codes".
const PASSING_ERROR_TYPES = new Set([
  'provider_overloaded',
  'provider_unavailable',
  'rate_limit_exceeded',
  'timeout',
  'server',
]);

/** `error.metadata.error_type`, OpenRouter's typed code for a failure. */
function errorTypeOf(error: unknown): string | undefined {
  const metadata = isRecord(error) ? error['metadata'] : undefined;
  const type = isRecord(metadata) ? metadata['error_type'] : undefined;
  return typeof type === 'string' ? type : undefined;
}

/** Whether a failure says that no endpoint qualifies: its typed fields first, then its sentence. */
function isNoEligibleEndpoint(
  status: number | undefined,
  errorType: string | undefined,
  message: string,
): boolean {
  if (errorType !== undefined && PASSING_ERROR_TYPES.has(errorType)) return false;
  if (NO_ELIGIBLE_ENDPOINT.test(message)) return true;
  return status === 503 && NO_PROVIDER_FOR_ROUTING.test(message);
}

/** Why {@link OpenRouterUnsentRequestError} was thrown. */
export type OpenRouterUnsentReason = 'model' | 'document' | 'tool-name';

/**
 * Thrown, before anything is sent, for a zero-data-retention request that could reach beyond the
 * zero-data-retention endpoints. It is never retryable.
 */
export class OpenRouterUnsentRequestError extends ProviderError {
  /** What in the request was refused. */
  readonly reason: OpenRouterUnsentReason;
  /** The model that was asked for. */
  readonly model: string;

  constructor(options: {
    model: string;
    reason: OpenRouterUnsentReason;
    /** The refused tool's name. */
    detail?: string | undefined;
  }) {
    const why: Record<OpenRouterUnsentReason, string> = {
      model: `the model "${options.model}" is a preset, a router or a variant that can send the prompt elsewhere`,
      document: 'OpenRouter may parse a document part outside the model; send its text instead',
      'tool-name': `OpenRouter may run the tool "${options.detail}" itself; rename the tool`,
    };
    super({
      provider: PROVIDER,
      cause: undefined,
      message: `[provider:${PROVIDER}] not sent with zero data retention: ${why[options.reason]}`,
    });
    this.reason = options.reason;
    this.model = options.model;
  }
}

/**
 * Thrown when a zero-data-retention request is refused because no endpoint of the model qualifies.
 * It is never retryable: the same request would be refused again.
 */
export class OpenRouterNoEligibleEndpointError extends ProviderError {
  /** The model that was asked for. */
  readonly model: string;

  constructor(options: {
    model: string;
    cause: unknown;
    refusal: string;
    usage?: GenerateResponse['usage'];
  }) {
    super({
      provider: PROVIDER,
      cause: options.cause,
      // The status OpenRouter answers the refusal with, whatever carried it here, so that neither
      // a retry nor a fallover chain treats it as a server failure.
      statusCode: 404,
      usage: options.usage,
      message: `[provider:${PROVIDER}] no zero-data-retention endpoint can serve model "${options.model}": ${options.refusal}`,
    });
    this.model = options.model;
  }
}

/** The text of a request error without the provider and status prefixes it arrived with. */
function refusalOf(message: string): string {
  return message.replace(/^\[provider:openrouter\] /, '').replace(/^\d{3} /, '');
}

/**
 * What a failed zero-data-retention request throws: {@link OpenRouterNoEligibleEndpointError} for
 * that refusal, and for any other 404 the same error saying what it may mean.
 */
export function toZeroDataRetentionError(error: ProviderError, model: string): ProviderError {
  // The SDK's errors hold the body's `error`; an error reported inside a 200 is that object.
  const body: unknown = bodyErrorOf(error.cause) ?? error.cause;
  const errorType = errorTypeOf(body);
  const refusal = refusalOf(error.message);
  if (isNoEligibleEndpoint(error.statusCode, errorType, refusal)) {
    return new OpenRouterNoEligibleEndpointError({
      model,
      cause: error.cause,
      refusal,
      usage: error.usage,
    });
  }
  if (error.statusCode !== 404 || errorType === 'image_not_found') return error;
  return new ProviderError({
    provider: PROVIDER,
    cause: error.cause,
    statusCode: 404,
    usage: error.usage,
    message: `${error.message} (this may be an unknown model, or one with no zero-data-retention endpoint)`,
  });
}

/**
 * A `fetch` that tells the OpenAI SDK not to retry the refusal above. OpenRouter documents 503 for
 * a request no provider satisfies, and the SDK retries a 503 unless the response says not to.
 */
export function markRefusalsNotRetryable(fetch: OpenRouterFetch | undefined): OpenRouterFetch {
  const send: OpenRouterFetch = fetch ?? ((input, init) => globalThis.fetch(input, init));
  return async (input, init) => {
    const response = await send(input, init);
    if (response.ok) return response;
    const text = await response.text();
    let body: unknown;
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = undefined;
    }
    const failure = bodyErrorOf(body);
    const headers = new Headers(response.headers);
    const message = failure?.message;
    if (
      message !== undefined &&
      isNoEligibleEndpoint(response.status, errorTypeOf(failure), message)
    ) {
      headers.set('x-should-retry', 'false');
    }
    return new Response(text, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
}

/**
 * Thrown when OpenRouter reports that a response stopped at the output-token limit
 * (`finish_reason: "length"`), whole or streamed. The response is discarded: its text is cut short
 * and any tool call in it may carry cut-off arguments, so nothing in it is returned or executed. A
 * run over this provider ends with `finishReason: 'error'` and this error.
 *
 * It is a {@link ProviderContractError} with the `truncated-stream` reason and keeps that class's
 * `name`, so Operative's loop treats it as one wherever it checks, across package copies included:
 * it is never retried, because the same request would stop at the same limit, and `usage`, the
 * billed usage of the discarded response, still counts toward the run.
 */
export class OpenRouterOutputLimitError extends ProviderContractError {
  /** OpenRouter's normalized finish reason. */
  readonly finishReason = 'length';
  /** The upstream provider's own finish reason, such as Anthropic's `max_tokens`, when reported. */
  readonly nativeFinishReason: string | undefined;
  /** OpenRouter's generation identifier for the discarded response, when reported. */
  readonly responseId: string | undefined;

  constructor(options: {
    usage: GenerateResponse['usage'];
    nativeFinishReason?: string | undefined;
    responseId?: string | undefined;
    toolCallCount: number;
  }) {
    super({
      provider: PROVIDER,
      reason: 'truncated-stream',
      blockType: options.toolCallCount > 0 ? 'tool_call' : 'text',
      partIndex: 0,
      usage: options.usage,
    });
    const native =
      options.nativeFinishReason === undefined
        ? ''
        : ` (upstream finish reason "${options.nativeFinishReason}")`;
    const discarded =
      options.toolCallCount > 0
        ? `its text and ${options.toolCallCount} tool call(s) were discarded unexecuted`
        : 'its text was discarded';
    this.message = `[provider:${PROVIDER}] the response stopped at the output-token limit${native}; ${discarded}.`;
    this.nativeFinishReason = options.nativeFinishReason;
    this.responseId = options.responseId;
  }
}

/** Structural guard for {@link OpenRouterOutputLimitError}, for a copy loaded from another package instance. */
export function isOpenRouterOutputLimitError(error: unknown): error is OpenRouterOutputLimitError {
  if (error instanceof OpenRouterOutputLimitError) return true;
  return (
    isProviderContractError(error) &&
    error.provider === PROVIDER &&
    (error as unknown as Record<string, unknown>)['finishReason'] === 'length'
  );
}

/** OpenRouter's `finish_reason`s: Chat Completions' table, plus `error` for a response that failed. */
function classifyOpenRouterFinishReason(finishReason: string | null | undefined): ProviderStop {
  return finishReason === 'error'
    ? 'provider-error'
    : classifyChatCompletionsFinishReason(finishReason);
}

/**
 * The `error` OpenRouter documents on a choice (`{ code, message }`), whole or streamed, when the
 * upstream provider failed after the response began. `undefined` when the choice carries none.
 */
export function choiceErrorOf(choice: object | undefined): OpenRouterBodyError | undefined {
  if (choice === undefined || !Object.hasOwn(choice, 'error')) return undefined;
  const value = (choice as Record<string, unknown>)['error'];
  return isRecord(value) ? value : undefined;
}

/**
 * Fails typed unless an OpenRouter response ended normally, before any of its text or tool calls
 * is returned. The output limit keeps {@link OpenRouterOutputLimitError} (COR-3028); every other
 * abnormal end, a refusal included, is the shared stop error.
 */
export function assertOpenRouterStop(options: {
  finishReason: string | null | undefined;
  nativeFinishReason: string | undefined;
  responseId: string | undefined;
  refusal: unknown;
  content: unknown;
  usage: GenerateResponse['usage'];
  toolCallCount: number;
}): void {
  const { finishReason, usage, toolCallCount } = options;
  if (classifyOpenRouterFinishReason(finishReason) === 'output-limit') {
    throw new OpenRouterOutputLimitError({
      usage,
      nativeFinishReason: options.nativeFinishReason,
      responseId: options.responseId,
      toolCallCount,
    });
  }
  assertChatCompletionsStop({
    provider: PROVIDER,
    finishReason,
    refusal: options.refusal,
    content: options.content,
    usage,
    toolCallCount,
    classify: classifyOpenRouterFinishReason,
  });
}
