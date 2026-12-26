/**
 * What every provider's `./connection` entry shares: a provider bound to one host-authorized model
 * connection. The provider packages supply the SDK, the endpoint and the header that carries the
 * credential; the rules that keep a credential where the host put it live here, once.
 *
 * The ports are structural, so nothing here depends on `@lostgradient/model-connections`: its
 * `ProviderAdmission`, `ModelConnection` and `AdmissionRequest` satisfy them.
 */
import { ProviderContractError, ProviderError, ToolCallParseError } from './errors.ts';
import { classifyProviderError } from './fallover/classify-error.ts';
import type { ErrorClassification } from './fallover/types.ts';
import { ProviderStopError } from './provider-stop.ts';
import { recordedClassifications } from './recorded-classification.ts';
import type { GenerateResponse } from './types.ts';

/** The `fetch` the host supplies. Every request a connection sends goes through it, and only it. */
export type ModelConnectionFetch = (input: string, init?: RequestInit) => Promise<Response>;

/** The fields of a model connection a binding reads. `ModelConnection` satisfies it. */
export interface ModelConnectionDescriptor {
  /** The connection's identifier. */
  readonly id: string;
  /** The revision the host holds now; the admission refuses any other. */
  readonly revision: number;
  /** Where the connection runs. */
  readonly runtime: string;
  /** How it authenticates. */
  readonly auth: string;
  /** Who pays. */
  readonly billing: string;
  /** What it is for. */
  readonly purpose: string;
}

/** The fields of an admission request a binding reads. `AdmissionRequest` satisfies it. */
export interface ModelConnectionRequest {
  /** Who the call is made for. */
  readonly principal: string;
  /** The workspace the connection belongs to. */
  readonly workspace: string;
  /** The deployment the call is made from. */
  readonly deployment: string;
}

/** The part of `ProviderAdmission` a binding calls. */
export interface ModelConnectionAdmission<
  Connection extends ModelConnectionDescriptor,
  Request extends ModelConnectionRequest,
> {
  /** Judges eligibility, reads the credential and judges again. Sends and records nothing. */
  admit(
    connection: Connection,
    request: Request,
  ): Promise<
    | { readonly ok: true; readonly handle: { reveal(): string | undefined } }
    | { readonly ok: false; readonly record: { readonly reason: string } }
  >;
  /** Admits, runs one call, and records a failure of it with the host. */
  dispatch<Value>(
    connection: Connection,
    request: Request,
    run: (handle: { reveal(): string | undefined }) => Promise<Value>,
  ): Promise<
    | { readonly ok: true; readonly value: Value }
    | {
        readonly ok: false;
        readonly record: { readonly reason: string; readonly failure?: string | undefined };
      }
  >;
}

/** What a host passes every provider's connection entry. */
export interface ModelConnectionBindingOptions<
  Connection extends ModelConnectionDescriptor,
  Request extends ModelConnectionRequest,
> {
  /** The host's admission: its authority, its credential operation and its failure record. */
  readonly admission: ModelConnectionAdmission<Connection, Request>;
  /** The descriptor the call is authorized under, with its revision. Copied at once. */
  readonly connection: Connection;
  /** The admission claim, including the selection the person made. Copied at once. */
  readonly request: Request;
  /** The `fetch` every request goes through. */
  readonly fetch: ModelConnectionFetch;
}

/** How one provider authenticates a request and where it may go. */
export interface ModelConnectionRules {
  /** The provider's name, for errors. */
  readonly provider: string;
  /** The only origin and path prefix a request may go to. */
  readonly baseURL: string;
  /** The pairs of `auth` and `billing` this provider accepts, written `auth/billing`. */
  readonly accepts: readonly string[];
  /** The runtimes accepted; every runtime when omitted. */
  readonly runtimes?: readonly string[] | undefined;
  /** The request headers the SDK built that are sent on. Every other header is dropped. */
  readonly forwardHeaders: readonly string[];
  /** Puts the admitted credential on a request. Not called for a connection with `none` auth. */
  authorize?(headers: Headers, credential: string): void;
  /** Whether an admitted credential is the kind this connection may send. */
  acceptsCredential?(credential: string): boolean;
}

/**
 * What a call to a bound connection throws. The message is fixed and no field or cause holds a
 * credential, a prompt or an answer. It is never retryable: a retry is a new request, and the host
 * decides whether a new selection allows one.
 */
export class ModelConnectionError extends ProviderError {
  /**
   * The host admission's reason when it refused the call, `provider-failure` when the call ran and
   * failed, `cancelled`, or why the connection refused the request itself.
   */
  readonly reason: string;
  /** The code the failure was recorded under, when the call ran and failed. */
  readonly failure: string | undefined;
  /** What the provider's own error classified as, read before its text was dropped. */
  readonly classification: ErrorClassification;

  constructor(options: {
    provider: string;
    reason: string;
    failure?: string | undefined;
    statusCode?: number | undefined;
    classification?: ErrorClassification | undefined;
    usage?: GenerateResponse['usage'] | undefined;
  }) {
    super({
      provider: options.provider,
      cause: undefined,
      message: `[provider:${options.provider}] the connection call ended: ${options.reason}${options.failure === undefined ? '' : ` (${options.failure})`}`,
      statusCode: options.statusCode,
      usage: options.usage,
    });
    this.name = 'ModelConnectionError';
    this.reason = options.reason;
    this.failure = options.failure;
    this.classification = options.classification ?? 'unknown';
    recordedClassifications.set(this, this.classification);
    Object.defineProperty(this, 'retryable', { value: false, enumerable: true });
  }
}

/** What one call's requests saw. */
export interface ModelConnectionGateState {
  /** Why the connection stopped a request, if it did. */
  denial: string | undefined;
  /** Whether the endpoint answered a request with a success status. */
  answered: boolean;
}

/** A provider bound to one connection. */
export interface ModelConnectionBinding {
  /** A `fetch` that admits every request just before it sends it. */
  gate(signal: AbortSignal | undefined): {
    readonly fetch: ModelConnectionFetch;
    readonly state: ModelConnectionGateState;
  };
  /**
   * Runs one model call through the host's admission. A response the model ended on its own terms
   * keeps the provider's error class, rebuilt without any of its text; every other failure is a
   * {@link ModelConnectionError}.
   */
  call(
    signal: AbortSignal | undefined,
    invoke: (fetch: ModelConnectionFetch) => Promise<GenerateResponse>,
    rebuild?: (error: unknown) => Error | undefined,
  ): Promise<GenerateResponse>;
  /**
   * Lists models through the host's admission. A request for any other connection or person than
   * the bound one is refused, and nothing is sent. `list` returns the raw answer for the host to
   * parse, or throws with the HTTP `status`; what reaches the caller carries only a discovery
   * `code`.
   */
  discover(
    asked: ModelConnectionDiscoveryRequest<ModelConnectionDescriptor>,
    list: (fetch: ModelConnectionFetch) => Promise<unknown>,
  ): Promise<unknown>;
}

/** What discovery asks of a provider. `DiscoveryProviderRequest` satisfies it. */
export interface ModelConnectionDiscoveryRequest<Connection extends ModelConnectionDescriptor> {
  /** The descriptor discovery was asked about. */
  readonly connection: Connection;
  /** Who discovery was asked for. */
  readonly request: ModelConnectionRequest;
}

/** The provider side of `createModelDiscovery`: `ModelDiscoveryProvider` accepts it. */
export interface ModelConnectionDiscoveryProvider<Connection extends ModelConnectionDescriptor> {
  /** Lists the connection's models, or throws a failure whose `code` discovery classifies. */
  discover(request: ModelConnectionDiscoveryRequest<Connection>): Promise<unknown>;
}

/** A listing that did not happen: a fixed message and the `code` discovery reads. */
function discoveryFailure(failure: string): Error {
  let code = 'unreachable';
  if (failure === 'quota-exhausted') code = 'quota-exhausted';
  else if (failure === 'runtime-unavailable') code = 'deployment-unavailable';
  else if (['reauthorize', 'operation-denied', 'account-changed'].includes(failure)) {
    code = 'reauthorize';
  }
  return Object.assign(new Error(code), { code });
}

/** What a denial is recorded as, so the host knows what to do next. */
function codeForDenial(reason: string): string {
  switch (reason) {
    case 'account-changed':
      return 'account-changed';
    case 'credential-unavailable':
    case 'credential-refused':
    case 'missing-evidence':
      return 'reauthorize';
    case 'authority-unavailable':
    case 'not-a-member':
    case 'environment-mismatch':
    case 'deployment-not-supported':
    case 'runtime-unavailable':
      return 'runtime-unavailable';
    default:
      return 'operation-denied';
  }
}

/** The provider's own error type for a failure reported inside a stream that had already begun. */
function vendorErrorType(error: unknown): string | undefined {
  let current = error;
  for (let depth = 0; depth < 4; depth += 1) {
    if (typeof current !== 'object' || current === null) return undefined;
    const type: unknown = Reflect.get(current, 'type');
    if (typeof type === 'string' && type.endsWith('_error')) return type;
    current = Reflect.get(current, 'cause');
  }
  return undefined;
}

/** Maps what a provider call threw to a stable code. Anything unexplained may have completed. */
function codeForFailure(error: unknown, statusCode: number | undefined): string {
  if (statusCode === 401 || statusCode === 403) return 'reauthorize';
  // 402 is a spent balance, as OpenRouter reports it.
  if (statusCode === 402 || statusCode === 429) return 'quota-exhausted';
  if (statusCode !== undefined && statusCode >= 500) return 'transient';
  const type = vendorErrorType(error);
  if (type === 'authentication_error' || type === 'permission_error') return 'reauthorize';
  if (type === 'rate_limit_error') return 'quota-exhausted';
  if (type === 'overloaded_error' || type === 'api_error') return 'transient';
  return 'uncertain-completion';
}

function wholeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** The values of `TokenUsage.billing`; anything else a usage record holds is not passed on. */
const BILLING_SOURCES = ['api-key', 'plan', 'platform', 'none', 'unknown'] as const;

/** The token counts of a usage record, its cost and who it bills, and nothing else from it. */
function countsOf(value: unknown): GenerateResponse['usage'] {
  if (typeof value !== 'object' || value === null) return undefined;
  const usage = value as Record<string, unknown>;
  const prompt = wholeNumber(usage['prompt']);
  const completion = wholeNumber(usage['completion']);
  const total = wholeNumber(usage['total']);
  if (prompt === undefined || completion === undefined || total === undefined) return undefined;
  const reported = Array.isArray(usage['unstated']) ? (usage['unstated'] as unknown[]) : [];
  const unstated = (['prompt', 'completion', 'total'] as const).filter((count) =>
    reported.includes(count),
  );
  const cacheReadTokens = wholeNumber(usage['cacheReadTokens']);
  const cacheCreationTokens = wholeNumber(usage['cacheCreationTokens']);
  const cost = usage['reportedCost'];
  const reportedCost =
    typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : undefined;
  const billing = BILLING_SOURCES.find((source) => source === usage['billing']);
  return {
    prompt,
    completion,
    total,
    ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
    ...(cacheCreationTokens === undefined ? {} : { cacheCreationTokens }),
    ...(reportedCost === undefined ? {} : { reportedCost }),
    ...(unstated.length === 0 ? {} : { unstated }),
    ...(billing === undefined ? {} : { billing }),
  };
}

/** The model's own endings, rebuilt so that no answer text, tool argument or cause survives. */
function modelSideError(provider: string, error: unknown): Error | undefined {
  if (error instanceof ProviderStopError) {
    const { stop } = error;
    if (stop !== 'output-limit' && stop !== 'content-filter' && stop !== 'refusal') {
      return undefined;
    }
    return new ProviderStopError({
      provider,
      stop,
      rawStop: undefined,
      usage: countsOf(error.usage),
      toolCallCount: wholeNumber(error.toolCallCount) ?? 0,
    });
  }
  if (error instanceof ToolCallParseError) {
    return new ToolCallParseError({
      provider,
      toolName: 'unknown',
      toolCallId: undefined,
      rawArguments: '',
      cause: undefined,
      usage: countsOf(error.usage),
    });
  }
  return undefined;
}

function destinationOf(baseURL: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(baseURL);
  } catch {
    throw new TypeError('A connection endpoint must be an absolute URL.');
  }
  if (
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    throw new TypeError(
      'A connection endpoint must be an http or https URL with no user information, query or fragment.',
    );
  }
  return parsed;
}

function goesTo(base: URL, input: string): boolean {
  let target: URL;
  try {
    target = new URL(input);
  } catch {
    return false;
  }
  return (
    target.origin === base.origin &&
    target.username === '' &&
    target.password === '' &&
    target.pathname.startsWith(`${base.pathname.replace(/\/+$/, '')}/`)
  );
}

function assertSupported(descriptor: ModelConnectionDescriptor, rules: ModelConnectionRules): void {
  const refuse = (reason: string) => {
    throw new ModelConnectionError({ provider: rules.provider, reason });
  };
  if (descriptor.purpose !== 'model-inference') refuse('purpose-not-supported');
  if (!rules.accepts.some((pair) => pair.startsWith(`${descriptor.auth}/`))) {
    refuse('mode-not-supported');
  }
  if (!rules.accepts.includes(`${descriptor.auth}/${descriptor.billing}`)) {
    refuse('billing-not-supported');
  }
  if (rules.runtimes !== undefined && !rules.runtimes.includes(descriptor.runtime)) {
    refuse('runtime-not-supported');
  }
}

/**
 * The model options that are data a caller could change between the call and the request. The other
 * objects a provider takes (`assembler`, `contextBudget`, `runtime`) are behavior with live state,
 * so they stay the caller's own.
 */
const DATA_OPTIONS = new Set([
  'providerRoute',
  'requestMetadata',
  'responseFormat',
  'rows',
  'stopSequences',
  'thinking',
  'toolChoice',
]);

/**
 * Model options copied at once, with anything that names a credential, client, endpoint or
 * provider-side cache refused: those belong to the connection.
 * @throws {TypeError} when `options` sets one of `owned`.
 */
export function snapshotConnectionModelOptions<Options extends object>(
  options: Options,
  owned: readonly string[],
): Options {
  const entries = Object.entries(options).map(([name, value]: [string, unknown]) => {
    if (value !== undefined && owned.includes(name)) {
      throw new TypeError(
        `A model call on a connection cannot set \`${name}\`: the connection owns it.`,
      );
    }
    // The pinned messages are copied as a list only: each message stays the caller's.
    if (name === 'pinnedMessages' && Array.isArray(value)) return [name, value.slice()] as const;
    const copied =
      DATA_OPTIONS.has(name) && typeof value === 'object' && value !== null
        ? structuredClone(value)
        : value;
    return [name, copied] as const;
  });
  return Object.fromEntries(entries) as Options;
}

/**
 * Binds a provider to the connection a host selected. Nothing is read from the environment and
 * nothing is cached: every request is admitted again, and carries only the credential that
 * admission just read.
 * @throws {ModelConnectionError} for a connection this provider does not serve. Nothing is sent.
 * @throws {TypeError} for a missing `fetch` or `admission`, or an unusable endpoint.
 */
export function createModelConnectionBinding<
  Connection extends ModelConnectionDescriptor,
  Request extends ModelConnectionRequest,
>(
  options: ModelConnectionBindingOptions<Connection, Request>,
  rules: ModelConnectionRules,
): ModelConnectionBinding {
  const { admission, fetch: hostFetch } = options;
  // Snapshot every caller-owned input before the first await.
  const connection = Object.freeze({ ...options.connection });
  const request = Object.freeze({ ...options.request });
  const provider = rules.provider;
  const forwarded = [...rules.forwardHeaders];
  assertSupported(connection, rules);
  const base = destinationOf(rules.baseURL);
  if (typeof hostFetch !== 'function') throw new TypeError('A connection needs a `fetch`.');
  if (typeof admission?.admit !== 'function' || typeof admission?.dispatch !== 'function') {
    throw new TypeError('A connection needs an `admission` with `admit` and `dispatch`.');
  }
  const anonymous = connection.auth === 'none';

  function gate(signal: AbortSignal | undefined) {
    const state: ModelConnectionGateState = { denial: undefined, answered: false };
    const deny = (reason: string): never => {
      state.denial = reason;
      throw new Error(reason);
    };
    const aborted = (init: RequestInit | undefined) =>
      signal?.aborted === true || init?.signal?.aborted === true;
    const gated: ModelConnectionFetch = async (input, init) => {
      if (!goesTo(base, input)) return deny('destination-refused');
      let admitted: Awaited<ReturnType<typeof admission.admit>>;
      try {
        admitted = await admission.admit(connection, request);
      } catch {
        return deny('authority-unavailable');
      }
      if (!admitted.ok) return deny(admitted.record.reason);
      const credential = anonymous ? undefined : admitted.handle.reveal();
      const headers = new Headers();
      const built = new Headers(init?.headers);
      for (const name of forwarded) {
        const value = built.get(name);
        if (value !== null) headers.set(name, value);
      }
      if (!anonymous) {
        if (typeof credential !== 'string' || credential.trim() === '') {
          return deny('credential-unavailable');
        }
        if (rules.acceptsCredential?.(credential) === false) return deny('credential-refused');
        try {
          rules.authorize?.(headers, credential);
        } catch {
          // A value no header can carry: the platform's message would quote it.
          return deny('credential-refused');
        }
      }
      // The caller may have cancelled while the admission awaited.
      if (aborted(init)) return deny('cancelled');
      const response = await hostFetch(input, { ...init, headers, redirect: 'manual' });
      // A redirect would carry the credential or the prompt to a destination nobody configured.
      if (
        response.redirected ||
        response.type === 'opaqueredirect' ||
        (response.status >= 300 && response.status < 400)
      ) {
        await response.body?.cancel().catch(() => undefined);
        return deny('redirect-refused');
      }
      state.answered = response.ok;
      return response;
    };
    return { fetch: gated, state };
  }

  type Outcome =
    | { readonly kind: 'response'; readonly response: GenerateResponse }
    | { readonly kind: 'cancelled'; readonly usage: GenerateResponse['usage'] }
    | { readonly kind: 'model-stop'; readonly error: Error };

  async function call(
    signal: AbortSignal | undefined,
    invoke: (fetch: ModelConnectionFetch) => Promise<GenerateResponse>,
    rebuild?: (error: unknown) => Error | undefined,
  ): Promise<GenerateResponse> {
    const cancelled = (usage?: GenerateResponse['usage']) =>
      new ModelConnectionError({ provider, reason: 'cancelled', usage });
    if (signal?.aborted === true) throw cancelled();
    const requests = gate(signal);
    let facts: {
      statusCode?: number | undefined;
      classification?: ErrorClassification;
      usage?: GenerateResponse['usage'];
    } = {};
    let outcome: Awaited<ReturnType<typeof admission.dispatch<Outcome>>>;
    try {
      outcome = await admission.dispatch<Outcome>(connection, request, async () => {
        try {
          const response = await invoke(requests.fetch);
          // A cancellation is one canceled result, not a partial answer.
          return signal?.aborted === true
            ? { kind: 'cancelled', usage: countsOf(response.usage) }
            : { kind: 'response', response };
        } catch (error) {
          const record =
            typeof error === 'object' && error !== null ? (error as Record<string, unknown>) : {};
          const usage = countsOf(record['usage']);
          // A cancellation is the caller's choice: it is returned, not recorded as a failure.
          if (signal?.aborted === true) return { kind: 'cancelled', usage };
          // The model ended on its own terms: the selected payer served it and nothing is spent.
          const stopped = rebuild?.(error) ?? modelSideError(provider, error);
          if (stopped !== undefined && requests.state.denial === undefined) {
            return { kind: 'model-stop', error: stopped };
          }
          const statusCode =
            error instanceof ProviderError || error instanceof ProviderContractError
              ? error.statusCode
              : wholeNumber(record['status']);
          facts = { statusCode, classification: classifyProviderError(error), usage };
          const code =
            requests.state.denial === undefined
              ? codeForFailure(error, statusCode)
              : codeForDenial(requests.state.denial);
          throw Object.assign(new Error(code), { code });
        }
      });
    } catch {
      throw new ModelConnectionError({ provider, reason: 'authority-unavailable' });
    }
    if (!outcome.ok) {
      const { reason, failure } = outcome.record;
      throw new ModelConnectionError({
        provider,
        // A request the connection itself stopped says why, not only that the call failed.
        reason: requests.state.denial ?? reason,
        failure,
        ...facts,
      });
    }
    const { value } = outcome;
    if (value.kind === 'cancelled') throw cancelled(value.usage);
    if (value.kind === 'model-stop') throw value.error;
    return value.response;
  }

  async function discover(
    asked: ModelConnectionDiscoveryRequest<ModelConnectionDescriptor>,
    list: (fetch: ModelConnectionFetch) => Promise<unknown>,
  ): Promise<unknown> {
    const { connection: other, request: claim } = asked;
    if (
      other.id !== connection.id ||
      other.revision !== connection.revision ||
      other.auth !== connection.auth ||
      other.billing !== connection.billing ||
      claim.principal !== request.principal ||
      claim.workspace !== request.workspace ||
      claim.deployment !== request.deployment
    ) {
      throw discoveryFailure('reauthorize');
    }
    const requests = gate(undefined);
    let outcome: Awaited<ReturnType<typeof admission.dispatch<unknown>>>;
    try {
      outcome = await admission.dispatch<unknown>(connection, request, async () => {
        try {
          return await list(requests.fetch);
        } catch (error) {
          const record = typeof error === 'object' && error !== null ? error : {};
          const status = wholeNumber(Reflect.get(record, 'status'));
          const code =
            requests.state.denial === undefined
              ? codeForFailure(error, status)
              : codeForDenial(requests.state.denial);
          throw Object.assign(new Error(code), { code });
        }
      });
    } catch {
      throw discoveryFailure('transient');
    }
    if (!outcome.ok) {
      throw discoveryFailure(outcome.record.failure ?? codeForDenial(outcome.record.reason));
    }
    return outcome.value;
  }

  return { gate, call, discover };
}
