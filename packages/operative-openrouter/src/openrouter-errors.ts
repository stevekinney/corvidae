import {
  isProviderContractError,
  ProviderContractError,
  ProviderError,
  type GenerateResponse,
} from '@lostgradient/operative/provider-kit';
import type { OpenRouterBodyError } from './openrouter-types.ts';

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
export function toOpenRouterError(error: unknown): ProviderError {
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
    ...(text === undefined ? {} : { message: `[provider:${PROVIDER}] ${text}` }),
  });
}

/** The {@link ProviderError} for an `error` OpenRouter returned inside a response or a stream chunk. */
export function bodyErrorToProviderError(body: OpenRouterBodyError): ProviderError {
  return new ProviderError({
    provider: PROVIDER,
    cause: body,
    statusCode: numericStatus(body.code),
    message: `[provider:${PROVIDER}] ${body.message ?? 'OpenRouter reported an error'}`,
  });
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
