import { isProviderContractError, ProviderError } from '@lostgradient/operative/provider-kit';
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
