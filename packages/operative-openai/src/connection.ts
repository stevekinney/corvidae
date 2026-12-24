/**
 * The OpenAI Responses provider bound to one host-authorized model connection.
 *
 * `createOpenAIResponsesConnection` dispatches through the connection the host selected and never
 * changes its payer: a ChatGPT plan connection talks to the plan endpoint with the plan's token, an
 * API-key connection talks to its own endpoint with its key, and no failure ever moves a request
 * to the other. The host owns every protected fact. It passes an admission (its own authority, its
 * own credential operation and its own failure record, as `@lostgradient/model-connections`'
 * `createProviderAdmission` builds one) and a `fetch` it controls. This entry keeps no application
 * singleton, imports no application and no engine, and holds no token past the request that read it.
 *
 * The ports below are structural, so this entry has no dependency on the model-connections
 * package: the real `ProviderAdmission`, `ModelConnection` and `AdmissionRequest` satisfy them.
 *
 * @module operative-openai/connection
 */

import type {
  GenerateContext,
  GenerateFunction,
  GenerateResponse,
  StreamingGenerateFunction,
  StreamingHandle,
} from '@lostgradient/operative/provider-kit';
import {
  isProviderContractError,
  ProviderError,
  ProviderStopError,
  ToolCallParseError,
  withBackendDescriptors,
} from '@lostgradient/operative/provider-kit';
import { VERSION } from 'openai/version';

import { openAIResponsesRows } from './openai-catalog.ts';
import { isOpenAIOutputLimitError, OpenAIOutputLimitError } from './openai-errors.ts';
import type { OpenAIPlanErrorKind } from './openai-plan.ts';
import { isOpenAIPlanError, listOpenAIPlanModels, OPENAI_PLAN_BASE_URL } from './openai-plan.ts';
import type {
  OpenAIResponsesClient,
  OpenAIResponsesPlanProviderOptions,
  OpenAIResponsesProviderOptions,
  OpenAIResponsesStreamingClient,
  OpenAIResponsesStreamProviderOptions,
} from './openai-responses-types.ts';
import {
  createOpenAIResponsesProvider,
  createOpenAIResponsesProviderStream,
} from './openai-responses.ts';

/** The API root an API-key connection talks to unless the host points it elsewhere. */
export const OPENAI_API_KEY_BASE_URL = 'https://api.openai.com/v1';

/** The `fetch` the host supplies. Every request this entry makes goes through it, and only it. */
export type ConnectionFetch = (input: string, init?: RequestInit) => Promise<Response>;

/** The fields of a model connection this entry binds to. `ModelConnection` satisfies it. */
export interface BoundConnection {
  /** The connection's identifier. */
  readonly id: string;
  /** The revision the host holds now; the admission refuses any other. */
  readonly revision: number;
  /** How it authenticates: `plan` or `api-key` are the modes this entry serves. */
  readonly auth: string;
  /** Who pays: `plan` for a plan, `api-key` for a key. */
  readonly billing: string;
  /** What it is for: this entry serves `model-inference`. */
  readonly purpose: string;
}

/** The fields of an admission request discovery is bound to. `AdmissionRequest` satisfies it. */
export interface BoundRequest {
  /** Who the call is made for. */
  readonly principal: string;
  /** The workspace the connection belongs to. */
  readonly workspace: string;
  /** The deployment the call is made from. */
  readonly deployment: string;
}

/** A credential the host's admission released for one call. */
export interface AdmittedHandle {
  /** The credential, or `undefined` when the host released none. */
  reveal(): string | undefined;
}

/** What `admit` answers. */
export type AdmitOutcome =
  | { readonly ok: true; readonly handle: AdmittedHandle }
  | { readonly ok: false; readonly record: { readonly reason: string } };

/** What `dispatch` answers. */
export type DispatchOutcome<Value> =
  | { readonly ok: true; readonly value: Value }
  | {
      readonly ok: false;
      readonly record: { readonly reason: string; readonly failure?: string | undefined };
    };

/** The part of `ProviderAdmission` this entry calls. */
export interface ConnectionAdmission<
  Connection extends BoundConnection,
  Request extends BoundRequest,
> {
  /** Judges eligibility, reads the credential and judges again. Sends and records nothing. */
  admit(connection: Connection, request: Request): Promise<AdmitOutcome>;
  /** Admits, runs one call, and records a failure of it with the host. */
  dispatch<Value>(
    connection: Connection,
    request: Request,
    run: (handle: AdmittedHandle) => Promise<Value>,
  ): Promise<DispatchOutcome<Value>>;
}

/** What discovery asks of the provider. `DiscoveryProviderRequest` satisfies it. */
export interface ConnectionDiscoveryRequest<Connection extends BoundConnection> {
  /** The descriptor discovery was asked about. */
  readonly connection: Connection;
  /** The principal, workspace and deployment discovery was asked about. */
  readonly request: BoundRequest;
}

/** The provider side of `createModelDiscovery`: `ModelDiscoveryProvider` accepts it. */
export interface ConnectionDiscoveryProvider<Connection extends BoundConnection> {
  /** Lists the connection's models, or throws a failure whose `code` discovery classifies. */
  discover(request: ConnectionDiscoveryRequest<Connection>): Promise<unknown>;
}

/** The stable failure codes a dispatched call is recorded under: `ProviderFailureCode`'s values. */
export type ConnectionFailureCode =
  | 'reauthorize'
  | 'runtime-unavailable'
  | 'account-changed'
  | 'operation-denied'
  | 'quota-exhausted'
  | 'transient'
  | 'uncertain-completion';

/** The options of {@link createOpenAIResponsesConnection}. */
export interface OpenAIResponsesConnectionOptions<
  Connection extends BoundConnection,
  Request extends BoundRequest,
> {
  /** The host's admission: its authority, its credential operation and its failure record. */
  readonly admission: ConnectionAdmission<Connection, Request>;
  /** The descriptor the call is authorized under, with its revision. Copied at once. */
  readonly connection: Connection;
  /** The admission claim, including the selection the person made. Copied at once. */
  readonly request: Request;
  /** The `fetch` every request goes through. */
  readonly fetch: ConnectionFetch;
  /** The plan endpoint's API root; `https://api.openai.com/v1` by default. */
  readonly planBaseURL?: string | undefined;
  /** The API-key endpoint's API root; `https://api.openai.com/v1` by default. */
  readonly apiKeyBaseURL?: string | undefined;
}

/** What a model call may set: the Responses provider's options, minus anything about credentials or endpoints. */
export type OpenAIConnectionModelOptions = Omit<
  OpenAIResponsesStreamProviderOptions,
  'client' | 'token' | 'apiKey' | 'baseURL'
>;

/** Why a call did not return a response. A code or a field name only: never a provider's message. */
export type OpenAIConnectionErrorReason = string;

/** The sanitized facts about a failure the endpoint explained. Every string is checked against the token. */
export interface OpenAIConnectionFailureDetail {
  /** What the plan endpoint said it was, for a plan connection. */
  readonly kind?: OpenAIPlanErrorKind;
  /** The HTTP status, when the endpoint answered. */
  readonly statusCode?: number;
  /** The vendor's `error.code`. */
  readonly vendorCode?: string;
  /** The request identifier the endpoint answered with. */
  readonly requestId?: string;
  /** What the vendor says to remove or fix, for an unsupported parameter. */
  readonly param?: string;
  /** Why a response that did arrive was not usable, from a fixed vocabulary. */
  readonly stop?: OpenAIConnectionStop;
  /** How many tool calls the unusable response carried, when the stop says. */
  readonly toolCallCount?: number;
  /** The identifier of the response the failure follows. */
  readonly responseId?: string;
  /** The billed usage the failure follows, when the response was seen. */
  readonly usage?: GenerateResponse['usage'];
}

/**
 * Why a response that arrived was not returned. The first four are the model's own ending and
 * leave the host's selection alone; the rest say the provider's answer could not be trusted.
 */
export type OpenAIConnectionStop =
  | 'output-limit'
  | 'content-filter'
  | 'refusal'
  | 'unparseable-tool-arguments'
  | 'paused'
  | 'provider-error'
  | 'no-terminal-signal'
  | 'unrecognized';

const MODEL_SIDE_STOPS: ReadonlySet<OpenAIConnectionStop> = new Set([
  'output-limit',
  'content-filter',
  'refusal',
  'unparseable-tool-arguments',
]);

/**
 * Whether anything a failure exposes holds one of the secrets: its message, any own text field
 * (a vendor's refusal, a raw stop, a response identifier, raw tool arguments) and its cause chain.
 */
function carriesSecret(error: unknown, secrets: readonly string[]): boolean {
  const live = secrets.filter((secret) => secret !== '');
  const seen = new Set<unknown>();
  const exposed: string[] = [];
  let current: unknown = error;
  while (typeof current === 'object' && current !== null && !seen.has(current)) {
    seen.add(current);
    // Own fields only, read through their descriptors: nothing is inherited, no getter runs.
    for (const name of Object.getOwnPropertyNames(current)) {
      const value: unknown = Object.getOwnPropertyDescriptor(current, name)?.value;
      if (typeof value === 'string') exposed.push(value);
    }
    current = Object.getOwnPropertyDescriptor(current, 'cause')?.value;
  }
  if (typeof current === 'string') exposed.push(current);
  return exposed.some((text) => live.some((secret) => text.includes(secret)));
}

function stopOf(
  error: unknown,
): { readonly stop: OpenAIConnectionStop; readonly toolCallCount?: number } | undefined {
  if (isOpenAIOutputLimitError(error)) return { stop: 'output-limit' };
  if (error instanceof ProviderStopError) {
    return { stop: error.stop, toolCallCount: error.toolCallCount };
  }
  if (error instanceof ToolCallParseError) return { stop: 'unparseable-tool-arguments' };
  return undefined;
}

/**
 * The same class of model-side error, rebuilt from the sanitized detail alone: no vendor text, no
 * raw arguments and no cause. It is what a model-side ending becomes when the original held a
 * credential, and it is still the class the agent loop's retry guards recognize.
 */
function withoutText(error: unknown, detail: OpenAIConnectionFailureDetail): Error {
  // The shared stop reports its count; an output limit says only whether a tool call was cut.
  const toolCallCount =
    detail.toolCallCount ??
    (isProviderContractError(error) && error.blockType === 'tool_call' ? 1 : 0);
  if (isOpenAIOutputLimitError(error)) {
    return new OpenAIOutputLimitError({
      usage: detail.usage,
      responseId: detail.responseId,
      toolCallCount,
    });
  }
  if (error instanceof ProviderStopError) {
    return new ProviderStopError({
      provider: 'openai',
      stop: error.stop,
      rawStop: undefined,
      usage: detail.usage,
      toolCallCount,
    });
  }
  return new ToolCallParseError({
    provider: 'openai',
    toolName: 'unknown',
    toolCallId: undefined,
    rawArguments: '',
    cause: undefined,
    usage: detail.usage,
  });
}

/**
 * What a call to the connection throws. The message is fixed, and no field, cause or detail holds a
 * credential. It is never retryable: a retry is a new request, and the host decides whether a new
 * selection allows one.
 */
export class OpenAIConnectionError extends ProviderError {
  /**
   * The host admission's reason when it refused the call, `provider-failure` when the call ran and
   * failed, or `cancelled`. A model's own ending (a limit, a filter, a refusal, arguments that do
   * not parse) is never this error: it is the provider's own error class, so the agent loop's
   * retry guards still recognize it, rebuilt without its text when that held a credential.
   */
  readonly reason: OpenAIConnectionErrorReason;
  /** The code the failure was recorded under, when the call ran and failed. */
  readonly failure: ConnectionFailureCode | undefined;
  /** The sanitized facts about the failure. */
  readonly detail: OpenAIConnectionFailureDetail;

  constructor(options: {
    reason: OpenAIConnectionErrorReason;
    failure?: ConnectionFailureCode | undefined;
    detail?: OpenAIConnectionFailureDetail | undefined;
  }) {
    super({
      provider: 'openai',
      cause: undefined,
      message: `[provider:openai] the connection call ended: ${options.reason}${options.failure === undefined ? '' : ` (${options.failure})`}`,
      statusCode: undefined,
      usage: options.detail?.usage,
    });
    this.name = 'OpenAIConnectionError';
    this.reason = options.reason;
    this.failure = options.failure;
    this.detail = options.detail ?? {};
  }
}

/** The discovery codes a provider may throw. */
type DiscoveryCode =
  'reauthorize' | 'signed-out' | 'unreachable' | 'quota-exhausted' | 'deployment-unavailable';

/** What discovery's `classifyDiscoveryFailure` reads: an own `code`, and a fixed message. */
class ConnectionDiscoveryFailure extends Error {
  readonly code: DiscoveryCode;

  constructor(code: DiscoveryCode) {
    super(code);
    this.name = 'ConnectionDiscoveryFailure';
    this.code = code;
  }
}

/** What the dispatched call throws for the admission to record: an own `code`, and a fixed message. */
class RecordedFailure extends Error {
  readonly code: ConnectionFailureCode;

  constructor(code: ConnectionFailureCode) {
    super(code);
    this.name = 'RecordedFailure';
    this.code = code;
  }
}

/** The key the SDK holds. It is never sent: every request's `Authorization` is replaced. */
const PLACEHOLDER_KEY = 'connection-managed';

const SUPPORTED: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['plan', new Set(['plan'])],
  ['api-key', new Set(['api-key'])],
]);

/** What a request's admission denied, as the recorded failure code. */
function codeForDenial(reason: string): ConnectionFailureCode {
  switch (reason) {
    case 'account-changed':
      return 'account-changed';
    case 'credential-unavailable':
    case 'missing-evidence':
      return 'reauthorize';
    case 'authority-unavailable':
    case 'not-a-member':
    case 'environment-mismatch':
    case 'deployment-not-supported':
      return 'runtime-unavailable';
    default:
      return 'operation-denied';
  }
}

const PLAN_KIND_CODES: Readonly<Record<OpenAIPlanErrorKind, ConnectionFailureCode>> = {
  unauthorized: 'reauthorize',
  forbidden: 'reauthorize',
  'token-unavailable': 'reauthorize',
  'scope-not-authorized': 'reauthorize',
  'invalid-authorization-context': 'reauthorize',
  'not-eligible': 'operation-denied',
  'invalid-user': 'operation-denied',
  'route-not-supported': 'operation-denied',
  'unsupported-capability': 'operation-denied',
  'usage-limit': 'quota-exhausted',
  unavailable: 'transient',
  'usage-unavailable': 'transient',
  'user-unavailable': 'transient',
};

/** Maps what a provider call threw to a stable code. Anything unexplained may have completed. */
function codeForFailure(error: unknown): ConnectionFailureCode {
  if (isOpenAIPlanError(error)) return PLAN_KIND_CODES[error.kind];
  if (error instanceof ProviderError) {
    const { statusCode } = error;
    if (statusCode === 401 || statusCode === 403) return 'reauthorize';
    if (statusCode === 429) return 'quota-exhausted';
    if (statusCode !== undefined && statusCode >= 500) return 'transient';
  }
  return 'uncertain-completion';
}

const SAFE_TEXT = /^[\w.[\]-]{1,128}$/;

/** A short identifier the endpoint sent, kept only when it is plain and does not hold the token. */
function plainText(value: unknown, secrets: readonly string[]): string | undefined {
  if (typeof value !== 'string' || !SAFE_TEXT.test(value)) return undefined;
  return secrets.some((secret) => secret !== '' && value.includes(secret)) ? undefined : value;
}

function wholeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function safeUsage(value: unknown): GenerateResponse['usage'] {
  if (typeof value !== 'object' || value === null) return undefined;
  const usage = value as Record<string, unknown>;
  const prompt = wholeNumber(usage['prompt']);
  const completion = wholeNumber(usage['completion']);
  const total = wholeNumber(usage['total']);
  if (prompt === undefined || completion === undefined || total === undefined) return undefined;
  const cacheReadTokens = wholeNumber(usage['cacheReadTokens']);
  const reported = Array.isArray(usage['unstated']) ? (usage['unstated'] as unknown[]) : [];
  const unstated = (['prompt', 'completion', 'total'] as const).filter((count) =>
    reported.includes(count),
  );
  return {
    prompt,
    completion,
    total,
    ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
    ...(unstated.length === 0 ? {} : { unstated }),
  };
}

/** The allowlisted facts of a thrown failure; nothing is copied through. */
function describeFailure(
  error: unknown,
  secrets: readonly string[],
): OpenAIConnectionFailureDetail {
  const record =
    typeof error === 'object' && error !== null ? (error as Record<string, unknown>) : {};
  const kind = isOpenAIPlanError(error) ? error.kind : undefined;
  const statusCode = wholeNumber(record['statusCode']);
  const vendorCode = plainText(record['code'], secrets);
  const requestId = plainText(record['requestId'], secrets);
  const param = plainText(record['param'], secrets);
  const usage = safeUsage(record['usage']);
  const stopped = stopOf(error);
  const toolCallCount = wholeNumber(stopped?.toolCallCount);
  const responseId = plainText(record['responseId'], secrets);
  return {
    ...(kind === undefined ? {} : { kind }),
    ...(stopped === undefined ? {} : { stop: stopped.stop }),
    ...(toolCallCount === undefined ? {} : { toolCallCount }),
    ...(responseId === undefined ? {} : { responseId }),
    ...(statusCode === undefined ? {} : { statusCode }),
    ...(vendorCode === undefined ? {} : { vendorCode }),
    ...(requestId === undefined ? {} : { requestId }),
    ...(param === undefined ? {} : { param }),
    ...(usage === undefined ? {} : { usage }),
  };
}

function discoveryCodeFor(failure: ConnectionFailureCode): DiscoveryCode {
  switch (failure) {
    case 'reauthorize':
    case 'operation-denied':
    case 'account-changed':
      return 'reauthorize';
    case 'runtime-unavailable':
      return 'deployment-unavailable';
    case 'quota-exhausted':
      return 'quota-exhausted';
    default:
      return 'unreachable';
  }
}

/** What one call's request gate saw: the admission's refusal that stopped it, and the token it sent. */
interface GateState {
  denial: string | undefined;
  /** The token the gate sent, kept only to keep it out of the failure detail. */
  token: string;
  /** Whether the endpoint answered a request with a success status. */
  answered: boolean;
}

function checkBaseURL(name: string, value: string | undefined, fallback: string): string {
  const chosen = value ?? fallback;
  let parsed: URL;
  try {
    parsed = new URL(chosen);
  } catch {
    throw new TypeError(`The OpenAI connection \`${name}\` must be an absolute URL.`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new TypeError(`The OpenAI connection \`${name}\` must be an http or https URL.`);
  }
  return chosen.replace(/\/+$/, '');
}

/** The connection a host binds: one descriptor, one billing source, one endpoint. */
export interface OpenAIResponsesConnection<Connection extends BoundConnection> {
  /** How the connection authenticates: `plan` or `api-key`. */
  readonly mode: 'plan' | 'api-key';
  /** The whole-response generate function for a model. Each call is one admitted request. */
  generate(model: OpenAIConnectionModelOptions): GenerateFunction;
  /** The streaming generate function for a model. */
  stream(model: OpenAIConnectionModelOptions): StreamingGenerateFunction;
  /** The discovery port: lists this connection's models through the same admission. */
  discoveryProvider(): ConnectionDiscoveryProvider<Connection>;
}

/** What the connection owns: a model call that names one is mixing credentials or endpoints. */
const OWNED_OPTIONS = ['apiKey', 'token', 'client', 'baseURL'] as const;

function snapshotModelOptions(options: OpenAIConnectionModelOptions): OpenAIConnectionModelOptions {
  // Own enumerable properties only, read now: the provider is built after the admission's awaits.
  const copy: Record<string, unknown> = { ...options };
  for (const name of OWNED_OPTIONS) {
    if (copy[name] !== undefined) {
      throw new TypeError(
        `A model call on a connection cannot set \`${name}\`: the connection owns its credential and endpoint.`,
      );
    }
  }
  if (options.requestMetadata !== undefined)
    copy['requestMetadata'] = { ...options.requestMetadata };
  // The format and its nested schema are the caller's: copy them deep, own data properties only.
  if (options.responseFormat !== undefined) {
    copy['responseFormat'] = structuredClone(options.responseFormat);
  }
  const { toolChoice } = options;
  if (typeof toolChoice === 'object' && toolChoice !== null) copy['toolChoice'] = { ...toolChoice };
  return copy as unknown as OpenAIConnectionModelOptions;
}

/**
 * Binds the Responses provider to the connection a host selected. The returned functions admit
 * every call and every request again, so a connection ID or an earlier admission grants nothing.
 * @throws {TypeError} for a connection that is not a plan or an API key used for model inference,
 * and for a base URL that is not an http or https URL. Nothing is sent.
 */
export function createOpenAIResponsesConnection<
  Connection extends BoundConnection,
  Request extends BoundRequest,
>(
  options: OpenAIResponsesConnectionOptions<Connection, Request>,
): OpenAIResponsesConnection<Connection> {
  // Snapshot every caller-owned input before the first await.
  const { admission, fetch: hostFetch } = options;
  const connection = Object.freeze({ ...options.connection });
  const request = Object.freeze({ ...options.request });
  const bound = {
    id: connection.id,
    revision: connection.revision,
    auth: connection.auth,
    billing: connection.billing,
  };
  if (connection.purpose !== 'model-inference') {
    throw new TypeError('The OpenAI connection must be for model inference.');
  }
  if (SUPPORTED.get(connection.auth)?.has(connection.billing) !== true) {
    throw new TypeError(
      'The OpenAI connection must be a ChatGPT plan billed to the plan, or an API key billed to the key.',
    );
  }
  if (typeof hostFetch !== 'function')
    throw new TypeError('The OpenAI connection needs a `fetch`.');
  if (typeof admission?.admit !== 'function' || typeof admission?.dispatch !== 'function') {
    throw new TypeError('The OpenAI connection needs an `admission` with `admit` and `dispatch`.');
  }
  const mode = connection.auth === 'plan' ? 'plan' : 'api-key';
  const baseURL =
    mode === 'plan'
      ? checkBaseURL('planBaseURL', options.planBaseURL, OPENAI_PLAN_BASE_URL)
      : checkBaseURL('apiKeyBaseURL', options.apiKeyBaseURL, OPENAI_API_KEY_BASE_URL);

  /**
   * The `fetch` one call's client sends through. Every request is admitted here, after the last
   * await before the send, and carries the credential that admission just read: whatever the
   * provider had built earlier, the host's authority is read again, and a denial sends nothing.
   */
  function gate(signal: AbortSignal | undefined): { fetch: ConnectionFetch; state: GateState } {
    const state: GateState = { denial: undefined, token: '', answered: false };
    const gated: ConnectionFetch = async (input, init) => {
      const admitted = await admission.admit(connection, request);
      if (!admitted.ok) {
        state.denial = admitted.record.reason;
        throw new Error('denied');
      }
      const token = admitted.handle.reveal();
      if (typeof token !== 'string' || token.trim() === '') {
        state.denial = 'credential-unavailable';
        throw new Error('denied');
      }
      // Read the host's state once more: the credential operation and the cancellation may have
      // moved while the admission awaited.
      if (signal?.aborted === true || init?.signal?.aborted === true) {
        state.denial = 'cancelled';
        throw new Error('cancelled');
      }
      // Rebuilt, so a header `OPENAI_CUSTOM_HEADERS` put on the SDK's request is never sent.
      const built = new Headers(init?.headers);
      const headers = new Headers({ authorization: `Bearer ${token}` });
      for (const name of ['content-type', 'accept', 'user-agent']) {
        const value = built.get(name);
        if (value !== null) headers.set(name, value);
      }
      state.token = token;
      const response = await hostFetch(input, { ...init, headers });
      state.answered = response.ok;
      return response;
    };
    return { fetch: gated, state };
  }

  async function createClient(
    clientFetch: ConnectionFetch,
  ): Promise<OpenAIResponsesClient & OpenAIResponsesStreamingClient> {
    const module = await import('openai');
    const OpenAI = module.default ?? module.OpenAI;
    // Nothing is read from the environment: the keys, the endpoint, the organization, the project,
    // the log level and the accepted type are fixed here, and the SDK never resends a request.
    return new OpenAI({
      apiKey: PLACEHOLDER_KEY,
      adminAPIKey: null,
      organization: null,
      project: null,
      webhookSecret: null,
      baseURL,
      maxRetries: 0,
      logLevel: 'off',
      // Applied after the environment's custom headers. The gate forwards no other custom header.
      defaultHeaders: new Headers({
        accept: 'application/json',
        // The SDK's own value, stated so a custom header cannot replace it.
        'user-agent': `OpenAI/JS ${VERSION}`,
      }),
      fetch: clientFetch as unknown as typeof fetch,
    });
  }

  type Invocation = (
    client: OpenAIResponsesClient & OpenAIResponsesStreamingClient,
    token: string,
  ) => Promise<GenerateResponse>;

  type Outcome =
    | { readonly kind: 'response'; readonly response: GenerateResponse }
    | { readonly kind: 'cancelled' }
    | {
        readonly kind: 'model-stop';
        /** The provider's own error, or its rebuilt twin when it held a credential. */
        readonly error: Error;
      };

  async function turn(context: GenerateContext, invoke: Invocation): Promise<GenerateResponse> {
    const { signal } = context;
    if (signal?.aborted === true) throw new OpenAIConnectionError({ reason: 'cancelled' });
    const requests = gate(signal);
    let captured: OpenAIConnectionFailureDetail = {};
    const outcome = await admission.dispatch<Outcome>(connection, request, async (handle) => {
      // A plan reads it through its token function, which refuses a blank one before any request.
      const token = handle.reveal() ?? '';
      try {
        const client = await createClient(requests.fetch);
        return { kind: 'response', response: await invoke(client, token) };
      } catch (error) {
        // A cancellation is the caller's choice: it is returned, not recorded as a failure.
        if (signal?.aborted === true) return { kind: 'cancelled' };
        const secrets = [token, requests.state.token];
        captured = describeFailure(error, secrets);
        // A response that arrived and ended on the model's own terms (a limit, a filter, a refusal,
        // arguments that do not parse) was served by the selected payer: nothing is uncertain and
        // no selection is spent. It is returned, not recorded, and a retry is admitted afresh.
        const stopped = stopOf(error);
        if (stopped !== undefined && MODEL_SIDE_STOPS.has(stopped.stop)) {
          return {
            kind: 'model-stop',
            error: carriesSecret(error, secrets) ? withoutText(error, captured) : (error as Error),
          };
        }
        throw new RecordedFailure(
          requests.state.denial === undefined
            ? codeForFailure(error)
            : codeForDenial(requests.state.denial),
        );
      }
    });
    if (!outcome.ok) {
      throw new OpenAIConnectionError({
        reason: outcome.record.reason,
        failure: (outcome.record.failure as ConnectionFailureCode | undefined) ?? undefined,
        detail: captured,
      });
    }
    const { value } = outcome;
    if (value.kind === 'cancelled') throw new OpenAIConnectionError({ reason: 'cancelled' });
    if (value.kind === 'model-stop') {
      // The provider's own error class, so the loop's guards that a retry would reproduce it
      // (`isProviderContractError`, `isToolCallParseError`) still hold.
      throw value.error;
    }
    return value.response;
  }

  function generate(modelOptions: OpenAIConnectionModelOptions): GenerateFunction {
    const snapshot = snapshotModelOptions(modelOptions);
    const whole: GenerateFunction = (context) =>
      turn(context, (client, token) =>
        mode === 'plan'
          ? createOpenAIResponsesProvider({
              ...snapshot,
              client,
              token: () => token,
            } as OpenAIResponsesPlanProviderOptions)(context)
          : createOpenAIResponsesProvider({
              ...snapshot,
              client,
            } as OpenAIResponsesProviderOptions)(context),
      );
    return withBackendDescriptors(whole, descriptorsOf(snapshot.model));
  }

  function stream(modelOptions: OpenAIConnectionModelOptions): StreamingGenerateFunction {
    const snapshot = snapshotModelOptions(modelOptions);
    const streaming: StreamingGenerateFunction = (
      context: GenerateContext & { streaming: StreamingHandle },
    ) =>
      turn(context, (client, token) =>
        createOpenAIResponsesProviderStream({
          ...snapshot,
          client,
          ...(mode === 'plan' ? { token: () => token } : {}),
        })(context),
      );
    return withBackendDescriptors(streaming, descriptorsOf(snapshot.model));
  }

  /**
   * The catalog rows of the selected model on this connection's endpoint, for media admission. An
   * endpoint other than OpenAI's own marks the rows ambiguous, as it does for the bare provider.
   */
  function descriptorsOf(model: string) {
    const custom = baseURL === OPENAI_API_KEY_BASE_URL ? undefined : baseURL;
    return openAIResponsesRows({ baseURL: custom }).filter(
      (descriptor) => descriptor.model === model,
    );
  }

  function discoveryProvider(): ConnectionDiscoveryProvider<Connection> {
    return {
      async discover(asked) {
        // Bound to the exact connection, revision, billing and scope this entry was made for.
        const sameConnection =
          asked.connection.id === bound.id &&
          asked.connection.revision === bound.revision &&
          asked.connection.auth === bound.auth &&
          asked.connection.billing === bound.billing &&
          asked.request.principal === request.principal &&
          asked.request.workspace === request.workspace &&
          asked.request.deployment === request.deployment;
        if (!sameConnection) throw new ConnectionDiscoveryFailure('reauthorize');
        const requests = gate(undefined);
        try {
          let identifiers: string[] | undefined;
          if (mode === 'plan') {
            const offered = await listOpenAIPlanModels({
              token: PLACEHOLDER_KEY,
              fetch: requests.fetch,
              baseURL,
            });
            identifiers = offered.map((model) => model.slug);
          } else {
            identifiers = await listApiKeyModels(requests.fetch, baseURL);
          }
          if (identifiers === undefined) return null;
          return {
            models: [...new Set(identifiers)].map((id) => ({ id, capabilities: ['responses'] })),
            health: 'healthy',
          };
        } catch (error) {
          const { denial } = requests.state;
          if (denial === 'missing-evidence') throw new ConnectionDiscoveryFailure('signed-out');
          // The endpoint answered with a success and the list still could not be read: the answer
          // is malformed, which is not a transport failure.
          if (denial === undefined && requests.state.answered && !isOpenAIPlanError(error)) {
            return null;
          }
          throw new ConnectionDiscoveryFailure(
            discoveryCodeFor(denial === undefined ? codeForFailure(error) : codeForDenial(denial)),
          );
        }
      },
    };
  }

  return { mode, generate, stream, discoveryProvider };
}

/** An API-key connection's model list: `GET {base}/models`, the `id` of each entry of `data`. */
async function listApiKeyModels(
  fetchModels: ConnectionFetch,
  baseURL: string,
): Promise<string[] | undefined> {
  const response = await fetchModels(`${baseURL}/models`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    throw new ProviderError({
      provider: 'openai',
      cause: undefined,
      statusCode: response.status,
      message: `[provider:openai] the model list failed (HTTP ${response.status})`,
    });
  }
  let body: unknown;
  try {
    body = (await response.json()) as unknown;
  } catch {
    return undefined;
  }
  const data =
    typeof body === 'object' && body !== null
      ? (body as Record<string, unknown>)['data']
      : undefined;
  if (!Array.isArray(data)) return undefined;
  const identifiers: string[] = [];
  for (const entry of data as unknown[]) {
    const identifier =
      typeof entry === 'object' && entry !== null
        ? (entry as Record<string, unknown>)['id']
        : undefined;
    if (typeof identifier === 'string' && identifier !== '') identifiers.push(identifier);
  }
  // A list whose every entry is unusable contradicts itself: it is no list of models.
  return data.length > 0 && identifiers.length === 0 ? undefined : identifiers;
}
