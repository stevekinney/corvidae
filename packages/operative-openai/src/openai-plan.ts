import type { GenerateResponse } from '@lostgradient/operative/provider-kit';
import { ProviderError } from '@lostgradient/operative/provider-kit';

/** The OpenAI API root a plan request goes to unless the host points it elsewhere. */
export const OPENAI_PLAN_BASE_URL = 'https://api.openai.com/v1';

/** What a plan failure was, whatever its status or the vendor's wording. */
export type OpenAIPlanErrorKind =
  | 'unauthorized'
  | 'forbidden'
  | 'unavailable'
  | 'not-eligible'
  | 'usage-limit'
  | 'usage-unavailable'
  | 'unsupported-capability'
  | 'route-not-supported'
  | 'invalid-user'
  | 'user-unavailable'
  | 'scope-not-authorized'
  | 'invalid-authorization-context'
  | 'token-unavailable';

interface PlanRule {
  readonly kind: OpenAIPlanErrorKind;
  readonly retryable: boolean;
}

// A code decides the kind; a failure with no code is classified by status. Whether to retry is the
// vendor's guidance for the kind, never the status's: a 429 usage limit is not retried.
const RULES_BY_CODE: ReadonlyMap<string, PlanRule> = new Map([
  ['subscription_sharing_user_not_eligible', { kind: 'not-eligible', retryable: false }],
  ['subscription_sharing_usage_limit_exceeded', { kind: 'usage-limit', retryable: false }],
  ['subscription_sharing_usage_unavailable', { kind: 'usage-unavailable', retryable: true }],
  [
    'subscription_sharing_unsupported_capability',
    { kind: 'unsupported-capability', retryable: false },
  ],
  ['subscription_sharing_route_not_supported', { kind: 'route-not-supported', retryable: false }],
  ['subscription_sharing_invalid_user', { kind: 'invalid-user', retryable: false }],
  ['subscription_sharing_user_unavailable', { kind: 'user-unavailable', retryable: true }],
  ['chatpass_v2_scope_not_authorized', { kind: 'scope-not-authorized', retryable: false }],
  [
    'chatpass_v2_invalid_authorization_context',
    { kind: 'invalid-authorization-context', retryable: false },
  ],
]);

const RULES_BY_STATUS: ReadonlyMap<number, PlanRule> = new Map([
  [401, { kind: 'unauthorized', retryable: false }],
  [403, { kind: 'forbidden', retryable: false }],
  [503, { kind: 'unavailable', retryable: true }],
]);

/** The codes the endpoint can also deliver inside a stream, as a `response.failed`. */
const IN_STREAM_CODES: ReadonlySet<string> = new Set([
  'subscription_sharing_usage_limit_exceeded',
  'subscription_sharing_usage_unavailable',
]);

/**
 * A failure of a ChatGPT plan request, typed by what the endpoint said. It is a
 * {@link ProviderError}, not a contract error, and its `retryable` comes from the vendor's guidance
 * for its kind, so `shouldRetryProviderError` agrees with it: a usage limit is never retried, and
 * a transient unavailability is. A failure inside a stream has no `statusCode`. No field, message
 * or cause holds the token.
 */
export class OpenAIPlanError extends ProviderError {
  /** What the failure was. */
  readonly kind: OpenAIPlanErrorKind;
  /** The vendor's `error.code`, when it gave one. */
  readonly code: string | undefined;
  /** The request identifier the endpoint answered with, when it did. */
  readonly requestId: string | undefined;
  /** What the vendor says to remove or fix, for an unsupported capability. */
  readonly param: string | undefined;
  /** The response id of a failure inside a stream. */
  readonly responseId: string | undefined;
  /** Whether the same request may succeed later: the vendor's guidance for the kind, not the status's. */
  override readonly retryable: boolean;

  constructor(options: {
    kind: OpenAIPlanErrorKind;
    retryable: boolean;
    cause: unknown;
    code?: string | undefined;
    statusCode?: number | undefined;
    requestId?: string | undefined;
    param?: string | undefined;
    responseId?: string | undefined;
    usage?: GenerateResponse['usage'];
    message?: string | undefined;
  }) {
    const details = [
      options.statusCode === undefined ? undefined : `HTTP ${options.statusCode}`,
      options.code,
      options.requestId === undefined ? undefined : `request ${options.requestId}`,
    ].filter((detail) => detail !== undefined);
    super({
      provider: 'openai',
      cause: options.cause,
      statusCode: options.statusCode,
      usage: options.usage,
      message:
        options.message ??
        `[provider:openai] ChatGPT plan request failed: ${options.kind}${details.length === 0 ? '' : ` (${details.join(', ')})`}`,
    });
    this.name = 'OpenAIPlanError';
    this.kind = options.kind;
    this.code = options.code;
    this.requestId = options.requestId;
    this.param = options.param;
    this.responseId = options.responseId;
    this.retryable = options.retryable;
  }
}

/** Structural guard for {@link OpenAIPlanError}, for a copy loaded from another package instance. */
export function isOpenAIPlanError(error: unknown): error is OpenAIPlanError {
  if (error instanceof OpenAIPlanError) return true;
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as Record<string, unknown>;
  return (
    candidate['name'] === 'OpenAIPlanError' &&
    typeof candidate['kind'] === 'string' &&
    typeof candidate['retryable'] === 'boolean' &&
    candidate['provider'] === 'openai'
  );
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * A plan error for a failure the endpoint answered before a stream opened, from its status and its
 * `error.code`; `undefined` for any other failure, which is the Responses provider's own result.
 */
function planErrorFromHttpFailure(failure: {
  status: number | undefined;
  code: string | undefined;
  param?: string | undefined;
  requestId?: string | undefined;
  cause: unknown;
}): OpenAIPlanError | undefined {
  const rule =
    (failure.code === undefined ? undefined : RULES_BY_CODE.get(failure.code)) ??
    (failure.code === undefined && failure.status !== undefined
      ? RULES_BY_STATUS.get(failure.status)
      : undefined);
  if (rule === undefined) return undefined;
  return new OpenAIPlanError({
    kind: rule.kind,
    retryable: rule.retryable,
    cause: failure.cause,
    code: failure.code,
    statusCode: failure.status,
    requestId: failure.requestId,
    param: failure.param,
  });
}

/** A plan error for an error the SDK threw: an `APIError` carries `status`, `code`, `param` and `requestID`. */
export function planErrorFromThrown(error: unknown): OpenAIPlanError | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const record = error as Record<string, unknown>;
  return planErrorFromHttpFailure({
    status: typeof record['status'] === 'number' ? record['status'] : undefined,
    code: readString(record['code']),
    param: readString(record['param']),
    requestId: readString(record['requestID']),
    cause: error,
  });
}

/**
 * A plan error for a `response.failed` that carries one of the codes the endpoint delivers inside
 * a stream; `undefined` for any other failure. It has no status, and keeps the response id and any
 * billed usage.
 */
export function planErrorFromFailedResponse(failure: {
  code: string | undefined;
  message: string | undefined;
  responseId: string | undefined;
  usage: GenerateResponse['usage'];
}): OpenAIPlanError | undefined {
  if (failure.code === undefined || !IN_STREAM_CODES.has(failure.code)) return undefined;
  const rule = RULES_BY_CODE.get(failure.code);
  if (rule === undefined) return undefined;
  return new OpenAIPlanError({
    kind: rule.kind,
    retryable: rule.retryable,
    cause: { code: failure.code, message: failure.message },
    code: failure.code,
    responseId: failure.responseId,
    usage: failure.usage,
  });
}

/** Fails typed, with a static message, when a plan token is missing: never the value it held. */
function tokenUnavailable(cause: unknown, message: string): OpenAIPlanError {
  return new OpenAIPlanError({
    kind: 'token-unavailable',
    retryable: false,
    cause,
    message: `[provider:openai] ${message}`,
  });
}

/**
 * Asks the host for the plan's token. A function that throws, or returns anything but a non-empty
 * string, fails as an {@link OpenAIPlanError} of kind `token-unavailable` before any request is
 * sent. The message is fixed: it never holds the thrown error's text or the returned value.
 */
export async function resolvePlanToken(token: () => string | Promise<string>): Promise<string> {
  let value: unknown;
  try {
    value = await token();
  } catch (error) {
    throw tokenUnavailable(error, 'the plan token function failed, so no request was sent');
  }
  if (typeof value !== 'string' || value.trim() === '') {
    throw tokenUnavailable(
      undefined,
      'the plan token function returned no usable token, so no request was sent',
    );
  }
  return value;
}

/** A model the plan offers: the `slug` to send as `model`, and the name to show. */
export interface OpenAIPlanModel {
  /** The identifier to send as the request's `model`. */
  readonly slug: string;
  /** The name to show a person. */
  readonly displayName: string;
}

/** The options of {@link listOpenAIPlanModels}. */
export interface ListOpenAIPlanModelsOptions {
  /** The plan's access token. */
  readonly token: string;
  /** The Fetch implementation; defaults to the global one. */
  readonly fetch?: ((input: string, init?: RequestInit) => Promise<Response>) | undefined;
  /** The API root; defaults to `https://api.openai.com/v1`. */
  readonly baseURL?: string | undefined;
  /** Aborts the request. */
  readonly signal?: AbortSignal | undefined;
}

async function readBody(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return undefined;
  }
}

function readRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

/**
 * Lists the models a ChatGPT plan offers: `GET {baseURL}/models` with the token, keeping the
 * entries whose `visibility` is `list`, in the body's order. The list is not the SDK's shape, so it
 * is read over Fetch, and it builds no catalog rows. A failure the plan endpoint explains is an
 * {@link OpenAIPlanError}; a body with no `models` array is a {@link ProviderError}.
 */
export async function listOpenAIPlanModels(
  options: ListOpenAIPlanModelsOptions,
): Promise<OpenAIPlanModel[]> {
  const token = await resolvePlanToken(() => options.token);
  const base = (options.baseURL ?? OPENAI_PLAN_BASE_URL).replace(/\/+$/, '');
  const fetchImplementation = options.fetch ?? globalThis.fetch.bind(globalThis);
  let response: Response;
  try {
    response = await fetchImplementation(`${base}/models`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
  } catch (error) {
    throw new ProviderError({
      provider: 'openai',
      cause: error,
      message: '[provider:openai] the plan model list request failed before a response',
    });
  }
  const body = await readBody(response);
  if (!response.ok) {
    const failure = readRecord(readRecord(body)['error']);
    const code = readString(failure['code']);
    const failed = {
      status: response.status,
      code,
      param: readString(failure['param']),
      requestId: readString(response.headers.get('x-request-id')),
      cause: { status: response.status, code },
    };
    throw (
      planErrorFromHttpFailure(failed) ??
      new ProviderError({
        provider: 'openai',
        cause: failed.cause,
        statusCode: response.status,
        message: `[provider:openai] the plan model list failed (HTTP ${response.status})`,
      })
    );
  }
  const models = readRecord(body)['models'];
  if (!Array.isArray(models)) {
    throw new ProviderError({
      provider: 'openai',
      cause: undefined,
      message: '[provider:openai] the plan model list carried no models array',
    });
  }
  const listed: OpenAIPlanModel[] = [];
  for (const entry of models) {
    const model = readRecord(entry);
    const slug = readString(model['slug']);
    if (model['visibility'] !== 'list' || slug === undefined) continue;
    listed.push({ slug, displayName: readString(model['display_name']) ?? slug });
  }
  return listed;
}
