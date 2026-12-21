/**
 * The host's ChatGPT plan (COR-3127): signs a person in with ChatGPT, keeps the credential
 * renewed in the home's storage, and contributes the plan's models as the `chatgpt` provider,
 * which asks for a fresh token on every request, so the plan, never an API key, pays for an agent
 * turn. The credential is the host's: the plugin contract is unchanged and no plugin sees a token.
 *
 * - **One account per home.** The store key `chatgpt-account` holds `{ "version": 1, "clientId":
 *   "<issued client identifier>" }`, written when a sign-in completes. A later sign-in passes that
 *   `clientId` to `begin`, so it reauthorizes the same account.
 * - **Local homes only, hosted-ready.** On a remote home {@link ChatgptPlan.status} reports
 *   `available: false, reason: "deployment"`, a sign-in or sign-out is refused with a
 *   {@link ChatgptUnavailableError}, no listener starts, nothing is written, and no provider loads.
 * - **The list of models is in memory only.** It is fetched when a sign-in completes, at start
 *   when signed in, and on a provider reload. Rows come from the last successful list: they are
 *   `unavailable` while no one is signed in, none exist before a list was fetched, and a failed
 *   fetch keeps the previous list. A usage limit never falls back to an API key.
 * - **A pending sign-in lives in memory,** with its loopback listener. A second start closes the
 *   first; a restart leaves nothing pending.
 * - **No token leaves.** A token is passed to the provider factory and nowhere else. A failure
 *   keeps only the sign-in package's own typed error, whose message holds no token, and nothing
 *   here logs one.
 *
 * @module chatgpt-plan
 */

import {
  ChatgptSignInError,
  createChatgptSignIn,
  type ChatgptSignIn,
  type CredentialStore,
  type FetchImplementation,
  type Session,
  type SignOutResult,
} from '@lostgradient/chatgpt-sign-in';
import {
  startLoopbackListener,
  type LoopbackListener,
  type LoopbackListenerOptions,
} from '@lostgradient/chatgpt-sign-in/loopback-listener';
import {
  OPENAI_REASONING_MODELS,
  OpenAIPlanError,
  createOpenAIResponsesProvider,
  createOpenAIResponsesProviderStream,
  isOpenAIPlanError,
  listOpenAIPlanModels,
  openAIResponsesRows,
  resolveOpenAIEffort,
  type OpenAIPlanModel,
  type OpenAIResponsesStreamingClient,
} from '@lostgradient/operative-openai';
import {
  deepFreeze,
  degradationOf,
  portableTiers,
  readBackendDescriptors,
  withBackendDescriptors,
  type BackendDescriptor,
  type ProviderConfigurationBase,
  type ProviderDefinition,
} from '@lostgradient/operative/provider-kit';

import type { GenerateResponse } from '@lostgradient/operative';

import { CHATGPT_RUN_FAILURE } from '~/src/lib/chatgpt-run-failure.ts';

import type { HostEligibility, HostWorkload, SafeExplanation } from './host-eligibility.ts';
import type { HostContributedProvider } from './provider-manager.ts';

/** The provider's name, which a catalog row's `provider` and an agent file's `model` prefix use. */
const CHATGPT_PROVIDER = 'chatgpt';

/** The connection the host's eligibility policy names the plan by (COR-3221). */
export const CHATGPT_CONNECTION_ID = 'chatgpt-plan';

/** The store key of the account pointer: the one ChatGPT account of the home. */
const CHATGPT_ACCOUNT_KEY = 'chatgpt-account';

/** The model whose limits every plan model takes: assumed at or under each plan model's own. */
const LIMITS_MODEL = 'gpt-4o';

/** The request fields the plan endpoint refuses, which a row does not offer. */
const REFUSED_PARAMETERS: ReadonlySet<string> = new Set([
  'maximumTokens',
  'temperature',
  'topP',
  'stopSequences',
  'requestMetadata',
]);

/** How long the list of models may take before the host serves without it. */
const LIST_TIMEOUT_MILLISECONDS = 10_000;

/** A sign-in or a sign-out on a home that cannot hold the credential. */
export class ChatgptUnavailableError extends Error {
  /** Why: a remote home is `deployment`, as every locked write reports. */
  readonly reason = 'deployment' as const;

  constructor() {
    super(
      'ChatGPT sign-in needs a local home. This host runs on remote storage, where the credential would belong to the deployment.',
    );
    this.name = 'ChatgptUnavailableError';
  }
}

/**
 * A call the host's eligibility policy refused (COR-3221). The message names a class of cause and
 * holds no account, credential or provider text; `explanation` is the same class as a code.
 */
class ChatgptEligibilityError extends Error {
  readonly explanation: SafeExplanation;

  constructor(explanation: SafeExplanation) {
    super(`The ChatGPT plan cannot be used for this call (${explanation}).`);
    this.name = 'ChatgptEligibilityError';
    this.explanation = explanation;
  }
}

/** What `GET /host/chatgpt` answers. No field holds a token. */
type ChatgptStatus = {
  /** False on a remote home, with `reason`. */
  readonly available: boolean;
  /** Why the plan is not available: a remote home is `deployment`. Absent when it is available. */
  readonly reason?: 'deployment';
  /**
   * Why a signed-in plan cannot be used now, as a class of cause (COR-3221): `selection` says
   * sign in again to choose the plan. Absent when the plan is usable.
   */
  readonly denied?: SafeExplanation;
  /** Whether a sign-in the host started is waiting for its callback. */
  readonly pending: boolean;
  readonly attempt?: { readonly id: string; readonly outcome: 'pending' | 'completed' | 'failed' };
  readonly expired?: boolean;
  readonly issue?: 'usage-limit' | 'not-eligible';
  /** Whether the plan can be used now: signed in, with the plan granted. */
  readonly signedIn: boolean;
  /** The saved account's email address, when the issuer reported one. */
  readonly email?: string;
  /** Whether the saved account grants plan use; `not_granted` counts as not signed in. */
  readonly planUse?: Session['planUse'];
  /** The plan's models from the last successful list. */
  readonly models: readonly OpenAIPlanModel[];
};

/** What {@link createChatgptPlan} reads. */
export type ChatgptPlanOptions = {
  /** Whether this host has a writable local home that can hold credentials. */
  readonly available: boolean;
  /** Where the credential is kept (`chatgpt-credential-store.ts`). */
  readonly store: CredentialStore;
  /** Reaches the issuer. Defaults to the global `fetch`. */
  readonly issuerFetch?: FetchImplementation;
  /** Reaches the plan's model list. Defaults to the global `fetch`. */
  readonly planFetch?: FetchImplementation;
  /** Where plan requests and the model list go. Defaults to the plan's own endpoint. */
  readonly planBaseURL?: string;
  /** Bounds a refresh, including obtaining the access token. */
  readonly modelListSignal?: () => AbortSignal;
  /** A streaming client to send plan requests with, for a test. Defaults to the SDK's. */
  readonly planClient?: OpenAIResponsesStreamingClient;
  /** Sent to the issuer as the application's name on a first registration. */
  readonly applicationName?: string;
  /** Milliseconds since the epoch. Defaults to `Date.now`. */
  readonly now?: () => number;
  /** How long before expiry a token is renewed. Defaults to the sign-in package's. */
  readonly renewalWindowMilliseconds?: number;
  /** Starts the callback listener. Defaults to the loopback listener of the sign-in package. */
  readonly startListener?: (options: LoopbackListenerOptions) => Promise<LoopbackListener>;
  /** Passed to every listener this plan starts (its lifetime, for instance). */
  readonly listener?: LoopbackListenerOptions;
  /** Waits between attempts to revoke a token. Defaults to a timer; a test injects its own. */
  readonly wait?: (milliseconds: number) => Promise<void>;
  /**
   * The host's eligibility policy (COR-3221), built over the plan's own account, revision and
   * credential read. Without it the plan applies only `available`. With it a sign-in is offered,
   * the plan is listed and a call runs only where the policy admits it, and a failed call is
   * recorded durably.
   */
  readonly eligibility?: (binding: ChatgptEligibilityBinding) => HostEligibility;
  /**
   * Who started a call, read from the host's own record of the run (`runId` is the generate
   * context's, never a caller's claim). Defaults to a direct call.
   */
  readonly workload?: (runId: string | undefined) => Promise<HostWorkload>;
};

/** What the plan lends the policy: the plan's current account, revision and credential read. */
type ChatgptEligibilityBinding = {
  /** The account of the saved sign-in, or `undefined` when none is loaded. */
  readonly account: () => string | undefined;
  /** Changes whenever a sign-in or a sign-out changes the credential. */
  readonly revision: () => number;
  /** Renews and reads the token. The policy calls it only after every judgement passes. */
  readonly readCredential: () => Promise<string>;
};

/** The ChatGPT plan of a home. See the module comment. */
export type ChatgptPlan = {
  /**
   * What the host reports. Reads the saved account, never the network.
   */
  status(): Promise<ChatgptStatus>;
  /** Supplies a renewed bearer credential to another local host-owned runtime. */
  accessToken(): Promise<string>;
  /**
   * Starts a sign-in: a listener on 127.0.0.1 and the URL to open. A start while another waits
   * closes the first listener. The URL can carry `id_token_hint`: never write it to a log.
   * @throws {ChatgptUnavailableError} On a remote home.
   */
  startSignIn(): Promise<{ readonly authorizationUrl: string; readonly attemptId: string }>;
  /** Abandons the named attempt only while it is still awaiting a callback. */
  cancelSignIn(attemptId: string): Promise<void>;
  /** The authorization page of this pending attempt, for an administrator reopening it. */
  signInPage(
    attemptId: string,
  ): { readonly authorizationUrl: string; readonly attemptId: string } | null;
  /**
   * Revokes the sign-in and clears it here. `clearedLocally: false` says the record kept changing
   * and the person is still signed in.
   * @throws {ChatgptUnavailableError} On a remote home.
   */
  signOut(): Promise<SignOutResult>;
  /** The providers to contribute: `chatgpt` once a list is held, none on a remote home. */
  hostProviders(): readonly HostContributedProvider[];
  /**
   * Reads the saved account and, when signed in, the list of models, bounded; a failed fetch keeps
   * the previous list. Called at start and on a provider reload.
   */
  refresh(): Promise<void>;
  /** Hands over the function that makes the host serve what changed (`providers.reload`). */
  attach(applyChange: () => Promise<unknown>): void;
  /** Settles once every sign-in callback and every change the plan started has been handled. */
  idle(): Promise<void>;
  /** Closes a waiting listener. */
  close(): Promise<void>;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type CachedPlanCatalog = {
  readonly subject: string;
  readonly freshness: string;
  readonly models: readonly OpenAIPlanModel[];
};

function cachedPlanCatalog(value: unknown): CachedPlanCatalog | undefined {
  if (!isPlainObject(value)) return undefined;
  const { subject, freshness, models } = value;
  if (typeof subject !== 'string' || typeof freshness !== 'string' || !Array.isArray(models))
    return undefined;
  const rows = models.flatMap((model: unknown) => {
    if (!isPlainObject(model)) return [];
    const { slug, displayName } = model;
    return typeof slug === 'string' && typeof displayName === 'string'
      ? [{ slug, displayName }]
      : [];
  });
  return rows.length === models.length ? { subject, freshness, models: rows } : undefined;
}

/** The effort a plan row offers, from the same resolver the request uses, so no tier is promised twice. */
function effortOf(model: string): BackendDescriptor['effort'] {
  const degradesTo = degradationOf((tier) => resolveOpenAIEffort(tier, model));
  return {
    portable: portableTiers(degradesTo),
    // The same set the request reads: a listed `o3` sends a reasoning effort, a `gpt-5` sends none.
    nativeMapping: OPENAI_REASONING_MODELS.has(model) ? 'native' : 'unsupported',
    degradesTo,
  };
}

/** The `gpt-4o` row of the Responses endpoint, whose limits and capabilities every plan row takes. */
function limitsRow(): BackendDescriptor {
  const row = openAIResponsesRows().find((candidate) => candidate.model === LIMITS_MODEL);
  if (row === undefined) throw new Error(`The catalog has no ${LIMITS_MODEL} row.`);
  return row;
}

/** The catalog row of one plan model: text only, unpriced (its cost is unknown), no sampling fields. */
function planRow(
  model: OpenAIPlanModel,
  signedIn: boolean,
  freshness: string,
  expired: boolean,
): BackendDescriptor {
  const { pricing, modalities, parameterCompatibility, ...base } = limitsRow();
  void pricing;
  const none = { input: false, output: false, sourceForms: [] };
  const textOnly: BackendDescriptor['modalities'] = {
    text: modalities.text,
    image: none,
    document: none,
    audio: none,
    video: none,
    file: none,
  };
  return deepFreeze({
    ...base,
    provider: CHATGPT_PROVIDER,
    endpoint: 'responses',
    model: model.slug,
    aliases: [],
    modelClass: model.displayName,
    modalities: textOnly,
    mimeFamilies: ['text'],
    mediaLimits: [],
    mediaCounts: [],
    providerFetchesRemoteUrls: false,
    parameterCompatibility: parameterCompatibility.filter(
      (field) => !REFUSED_PARAMETERS.has(field),
    ),
    effort: effortOf(model.slug),
    endpointAmbiguous: false,
    batchInference: false,
    availability: signedIn ? 'available' : 'unavailable',
    ...(expired ? { showWhileUnavailable: true as const } : {}),
    health: 'unknown',
    source: 'provider-reported',
    freshness,
  });
}

/** Create the plan of a home. */
export function createChatgptPlan(options: ChatgptPlanOptions): ChatgptPlan {
  const { available } = options;
  const now = options.now ?? (() => Date.now());
  const store = options.store;
  const issuerFetch = options.issuerFetch ?? ((input, init) => fetch(input, init));
  const signIn: ChatgptSignIn = createChatgptSignIn({
    store,
    fetch: (input, init) => {
      const deadline = AbortSignal.timeout(LIST_TIMEOUT_MILLISECONDS);
      const signal = init?.signal == null ? deadline : AbortSignal.any([init.signal, deadline]);
      return issuerFetch(input, { ...init, signal });
    },
    applicationName: options.applicationName ?? 'Interborough',
    now,
    ...(options.renewalWindowMilliseconds === undefined
      ? {}
      : { renewalWindowMilliseconds: options.renewalWindowMilliseconds }),
    ...(options.wait === undefined ? {} : { wait: options.wait }),
  });
  const startListener = options.startListener ?? startLoopbackListener;

  // What the host knows now, in memory: the saved account's session and the last list.
  let session: Session | undefined;
  let explicitlySignedOut = false;
  let models: readonly OpenAIPlanModel[] | undefined;
  let freshness = new Date(now()).toISOString();
  type Pending = {
    readonly id: string;
    readonly authorizationUrl: string;
    readonly wasSignedOut: boolean;
    readonly listener: LoopbackListener;
    readonly state: string;
    readonly existingClientId: string | undefined;
    completing: boolean;
    done?: Promise<void>;
  };
  let pending: Pending | undefined;
  let lastAttempt: ChatgptStatus['attempt'];
  let issue: ChatgptStatus['issue'];
  let connectionRevision = 0;
  let applyChange: (() => Promise<unknown>) | undefined;
  const changes = new Set<Promise<unknown>>();
  let operations: Promise<unknown> = Promise.resolve();

  function inOrder<T>(operation: () => Promise<T>): Promise<T> {
    const running = operations.then(operation, operation);
    operations = running.catch(() => undefined);
    return running;
  }
  let closed = false;

  // The host's eligibility policy over this plan (COR-3221). What it last decided is held for the
  // synchronous catalog; every call is judged again when it runs.
  const policy = options.eligibility?.({
    account: () => session?.subject,
    revision: () => connectionRevision,
    readCredential: () => accessToken(),
  });
  const workload = options.workload ?? (() => Promise.resolve('direct' as const));
  let connectable = policy === undefined;
  let eligible = policy === undefined;
  let denied: SafeExplanation | undefined;

  /** Asks the policy again, with the same function a call is gated by. Any failure denies. */
  async function refreshEligibility(): Promise<void> {
    if (policy === undefined) return;
    try {
      connectable = await policy.canConnect(CHATGPT_CONNECTION_ID);
      const decision = await policy.decide(CHATGPT_CONNECTION_ID, 'direct');
      eligible = decision.eligible;
      denied = decision.eligible ? undefined : decision.explanation;
    } catch {
      connectable = false;
      eligible = false;
      denied = 'unavailable';
    }
  }

  /** Whether a person may connect or disconnect the plan here: the home can hold it and the policy allows it. */
  async function mayConnect(): Promise<boolean> {
    if (!available) return false;
    if (policy === undefined) return true;
    try {
      return await policy.canConnect(CHATGPT_CONNECTION_ID);
    } catch {
      return false;
    }
  }

  const usable = (candidate: Session | undefined): boolean =>
    candidate !== undefined && candidate.signedIn && candidate.planUse === 'granted';

  /** Makes the host serve what changed, without making the caller wait for it. */
  function queueChange(): Promise<void> {
    if (applyChange === undefined) return Promise.resolve();
    const running = applyChange().then(
      () => undefined,
      // The host reports its own failure to apply; none of it concerns a token.
      () => undefined,
    );
    changes.add(running);
    void running.finally(() => changes.delete(running));
    return running;
  }

  async function readPointer(): Promise<
    | {
        readonly clientId: string;
        readonly signedOut: boolean;
        readonly revision: string;
        readonly catalog: CachedPlanCatalog | undefined;
      }
    | undefined
  > {
    const stored = await store.read(CHATGPT_ACCOUNT_KEY);
    if (stored === undefined || !isPlainObject(stored.value)) return undefined;
    const { version, clientId, signedOut, catalog } = stored.value;
    return version === 1 && typeof clientId === 'string' && clientId !== ''
      ? {
          clientId,
          signedOut: signedOut === true,
          revision: stored.revision,
          catalog: cachedPlanCatalog(catalog),
        }
      : undefined;
  }

  async function savePointer(clientId: string, signedOut = false): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const stored = await store.read(CHATGPT_ACCOUNT_KEY);
      const written = await store.write(
        CHATGPT_ACCOUNT_KEY,
        { version: 1, clientId, ...(signedOut ? { signedOut: true } : {}) },
        stored?.revision,
      );
      if (written.ok) return;
    }
    throw new ChatgptSignInError('store_conflict', 'The account could not be saved.', true);
  }

  /** The saved account's session, from storage alone. A record that cannot be read is no session. */
  async function loadSession(): Promise<Session | undefined> {
    try {
      const pointer = await readPointer();
      const previous = session?.subject;
      session = pointer === undefined ? undefined : await signIn.getSession(pointer.clientId);
      explicitlySignedOut = pointer?.signedOut === true;
      if (!explicitlySignedOut && session !== undefined && previous !== session.subject) {
        const cached = pointer?.catalog;
        models = cached?.subject === session.subject ? cached.models : undefined;
        if (cached?.subject === session.subject) freshness = cached.freshness;
      }
    } catch {
      session = undefined;
    }
    await refreshEligibility();
    return session;
  }

  /** The access token of the saved account, renewed first when it is in the renewal window. */
  async function accessToken(): Promise<string> {
    const pointer = await readPointer();
    if (pointer === undefined)
      throw new ChatgptSignInError('sign_in_again', 'Sign in with ChatGPT first.', false, {
        reason: 'account_unknown',
      });
    try {
      const token = await signIn.getAccessToken(pointer.clientId);
      if (token.planUse !== 'granted')
        throw new ChatgptSignInError(
          'sign_in_again',
          'This ChatGPT account does not grant plan use.',
        );
      return token.accessToken;
    } catch (error) {
      if (error instanceof ChatgptSignInError && error.code === 'sign_in_again') {
        // The credential is no longer usable: the rows say so from the next load on. A call made
        // while the plan is already unusable changes nothing, so it does not touch the catalog.
        const was = usable(session);
        await loadSession();
        if (usable(session) !== was) void queueChange();
      }
      throw error;
    }
  }

  /**
   * The token the model list is fetched with. Under a policy the list is a call like any other:
   * a denied plan reads no token and sends no request, and the previous list stands.
   */
  async function listingToken(): Promise<string> {
    if (policy === undefined) return accessToken();
    const granted = await policy.admit(CHATGPT_CONNECTION_ID, 'direct');
    if (!granted.ok) throw new ChatgptEligibilityError(granted.explanation);
    return granted.handle.reveal() ?? '';
  }

  async function fetchModels(): Promise<void> {
    const signal = options.modelListSignal?.() ?? AbortSignal.timeout(LIST_TIMEOUT_MILLISECONDS);
    const aborted = Promise.withResolvers<never>();
    const stop = () => aborted.reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    try {
      signal.throwIfAborted();
      const subject = session?.subject;
      const pointer = await Promise.race([readPointer(), aborted.promise]);
      if (subject === undefined || pointer === undefined || pointer.signedOut) return;
      const revision = connectionRevision;
      const token = await Promise.race([listingToken(), aborted.promise]);
      const listed = await Promise.race([
        listOpenAIPlanModels({
          token,
          ...(options.planFetch === undefined ? {} : { fetch: options.planFetch }),
          ...(options.planBaseURL === undefined ? {} : { baseURL: options.planBaseURL }),
          signal,
        }),
        aborted.promise,
      ]);
      if (revision !== connectionRevision || session?.subject !== subject) return;
      const seen = new Set<string>();
      models = listed.filter((model) => !seen.has(model.slug) && seen.add(model.slug));
      freshness = new Date(now()).toISOString();
      if (
        pointer.catalog?.subject !== subject ||
        JSON.stringify(pointer.catalog.models) !== JSON.stringify(models)
      ) {
        await store.write(
          CHATGPT_ACCOUNT_KEY,
          {
            version: 1,
            clientId: pointer.clientId,
            catalog: { subject, freshness, models },
          },
          pointer.revision,
        );
      }
    } catch {
      // The previous list stands, and the error may name a request: nothing of it is kept.
    } finally {
      signal.removeEventListener('abort', stop);
    }
  }

  async function observe(
    signal: AbortSignal | undefined,
    generate: () => Promise<GenerateResponse>,
  ): Promise<GenerateResponse> {
    const revision = connectionRevision;
    try {
      const response = await generate();
      if (revision === connectionRevision && signal?.aborted !== true) {
        const changed = issue === 'not-eligible';
        issue = undefined;
        if (changed) void queueChange();
      }
      return response;
    } catch (error) {
      if (!isOpenAIPlanError(error)) throw error;
      const kind = error.kind;
      const recovery =
        kind === 'token-unavailable' &&
        error.cause instanceof ChatgptSignInError &&
        error.cause.code === 'sign_in_again'
          ? 'sign-in-again'
          : kind === 'usage-limit' || kind === 'not-eligible'
            ? kind
            : undefined;
      if (recovery === undefined) throw error;
      if (revision === connectionRevision && recovery !== 'sign-in-again') {
        const changed = (issue === 'not-eligible') !== (recovery === 'not-eligible');
        issue = recovery;
        if (changed) void queueChange();
      }
      throw new OpenAIPlanError({
        kind,
        message: CHATGPT_RUN_FAILURE[recovery],
        cause: error.cause,
        retryable: error.retryable,
        code: error.code,
        statusCode: error.statusCode,
        requestId: error.requestId,
        param: error.param,
        responseId: error.responseId,
        usage: error.usage,
      });
    }
  }

  function providerOptions(model: string, token: () => Promise<string> = accessToken) {
    return {
      model,
      token,
      ...(options.planClient === undefined ? {} : { client: options.planClient }),
      ...(options.planBaseURL === undefined ? {} : { baseURL: options.planBaseURL }),
    };
  }

  /** The error a failed credential read surfaces as, the way the provider reports a token that failed. */
  function tokenFailure(cause: unknown): OpenAIPlanError {
    return new OpenAIPlanError({
      kind: 'token-unavailable',
      retryable: false,
      cause,
      message: '[provider:openai] the plan token function failed, so no request was sent',
    });
  }

  /**
   * Runs one call under the policy (COR-3221): judged, the token read, judged again, then `run`
   * with that token. The call ran or it did not: a refusal makes no request, a failure is recorded
   * durably before it is rethrown, and nothing tries an API key. A call the person aborted is not
   * a failure of the plan and records nothing.
   */
  async function admitted<Result>(
    context: { readonly signal?: AbortSignal | undefined; readonly runId?: string | undefined },
    run: (token: () => Promise<string>) => Promise<Result>,
  ): Promise<Result> {
    if (policy === undefined) return run(accessToken);
    const signal = context.signal;
    type Ran = { readonly ran: Result } | { readonly abandoned: unknown };
    const outcome = await policy.dispatch(
      CHATGPT_CONNECTION_ID,
      await workload(context.runId),
      async (handle): Promise<Ran> => {
        const token = handle.reveal();
        try {
          return { ran: await run(async () => token ?? '') };
        } catch (error) {
          // An abort is the person's, not the plan's: the policy is told the call did not fail.
          if (signal?.aborted !== true) throw error;
          return { abandoned: error };
        }
      },
    );
    if (outcome.ok) {
      if ('abandoned' in outcome.value) throw outcome.value.abandoned;
      return outcome.value.ran;
    }
    await refreshEligibility();
    void queueChange();
    if ('thrown' in outcome) throw outcome.thrown;
    if (outcome.credentialError !== undefined) throw tokenFailure(outcome.credentialError);
    throw new ChatgptEligibilityError(outcome.explanation);
  }

  const definition: ProviderDefinition<typeof CHATGPT_PROVIDER, ProviderConfigurationBase> = {
    name: CHATGPT_PROVIDER,
    // Only the model is read: an API key can never reach the plan.
    generate(configuration) {
      const descriptors = createOpenAIResponsesProvider(providerOptions(configuration.model));
      return withBackendDescriptors<ReturnType<typeof createOpenAIResponsesProvider>>(
        (context) =>
          observe(context.signal, () =>
            policy === undefined
              ? descriptors(context)
              : admitted(context, (token) =>
                  createOpenAIResponsesProvider(providerOptions(configuration.model, token))(
                    context,
                  ),
                ),
          ),
        readBackendDescriptors(descriptors),
      );
    },
    stream(configuration) {
      const descriptors = createOpenAIResponsesProviderStream(providerOptions(configuration.model));
      return withBackendDescriptors<ReturnType<typeof createOpenAIResponsesProviderStream>>(
        (context) =>
          observe(context.signal, () =>
            policy === undefined
              ? descriptors(context)
              : admitted(context, (token) =>
                  createOpenAIResponsesProviderStream(providerOptions(configuration.model, token))(
                    context,
                  ),
                ),
          ),
        readBackendDescriptors(descriptors),
      );
    },
  };

  /** Ends a listener and forgets the attempt it waited for, so its state can never complete. */
  async function discard(attempt: Pending): Promise<void> {
    await attempt.listener.close();
    await store.takePending(attempt.state);
    if (pending === attempt) pending = undefined;
  }

  /** Waits for the callback of one attempt and completes it; any failure leaves the account as it was. */
  async function finish(attempt: Pending): Promise<void> {
    try {
      const query = await attempt.listener.callback;
      if (pending !== attempt || closed) return;
      attempt.completing = true;
      const completed = await signIn.complete(query);
      if (completed.clientId !== attempt.existingClientId || attempt.wasSignedOut) {
        try {
          await savePointer(completed.clientId);
        } catch (error) {
          // The credential was saved by the exchange. Revoke and clear it if its pointer failed.
          await signIn.signOut(completed.clientId);
          throw error;
        }
      }
      connectionRevision += 1;
      issue = undefined;
      await loadSession();
      // Signing in is the person's explicit choice of the plan: the host numbers it, and a
      // failure that spent an earlier choice stays spent until this one.
      if (policy !== undefined) {
        try {
          await policy.select(CHATGPT_CONNECTION_ID);
        } catch (error) {
          // No selection was recorded, so the credential just saved could never be used: revoke
          // and clear it, as a pointer that failed to save is.
          await signIn.signOut(completed.clientId).catch(() => undefined);
          await savePointer(completed.clientId, true).catch(() => undefined);
          connectionRevision += 1;
          await loadSession();
          throw error;
        }
        await refreshEligibility();
      }
      await fetchModels();
      await queueChange();
      if (pending === attempt) lastAttempt = { id: attempt.id, outcome: 'completed' };
    } catch {
      if (pending === attempt) lastAttempt = { id: attempt.id, outcome: 'failed' };
      // Abandoned, closed, refused or failed at the issuer: nothing was saved that was not before.
    } finally {
      await discard(attempt).catch(() => undefined);
    }
  }

  async function start() {
    if (closed) throw new ChatgptSignInError('listener_closed', 'The host is closing.');
    if (pending?.completing === true) await pending.done;
    const listener = await startListener(options.listener ?? {});
    try {
      const pointer = await readPointer();
      const begin = (clientId: string | undefined) =>
        signIn.begin({
          redirectPort: listener.port,
          ...(clientId === undefined ? {} : { clientId }),
        });
      let begun: Awaited<ReturnType<ChatgptSignIn['begin']>>;
      try {
        begun = await begin(pointer?.clientId);
      } catch (error) {
        // A pointer whose record is gone starts a new registration instead.
        if (
          pointer === undefined ||
          !(error instanceof ChatgptSignInError) ||
          error.code !== 'account_unknown'
        )
          throw error;
        begun = await begin(undefined);
      }
      listener.expectState(begun.attempt.state);
      const previous = pending;
      if (previous?.completing === true) await previous.done;
      const attempt: Pending = {
        id: crypto.randomUUID(),
        authorizationUrl: begun.authorizationUrl.toString(),
        wasSignedOut: pointer?.signedOut === true,
        listener,
        state: begun.attempt.state,
        existingClientId: begun.attempt.clientId,
        completing: false,
      };
      pending = attempt;
      if (previous !== undefined) await discard(previous);
      if (closed) {
        await discard(attempt);
        throw new ChatgptSignInError('listener_closed', 'The host is closing.');
      }
      const done = finish(attempt);
      attempt.done = done;
      changes.add(done);
      void done.finally(() => changes.delete(done));
      return { authorizationUrl: attempt.authorizationUrl, attemptId: attempt.id };
    } catch (error) {
      await listener.close();
      throw error;
    }
  }

  async function idle(): Promise<void> {
    while (changes.size > 0) await Promise.all(changes);
  }

  async function performSignOut(): Promise<SignOutResult> {
    const waiting = pending;
    if (waiting?.completing === true) await waiting.done;
    else if (waiting !== undefined) {
      pending = undefined;
      await discard(waiting);
    }
    const pointer = await readPointer();
    if (pointer === undefined) return { revocation: 'already_invalid', clearedLocally: true };
    let result: SignOutResult;
    try {
      result = await signIn.signOut(pointer.clientId);
    } catch (error) {
      if (!(error instanceof ChatgptSignInError) || error.code !== 'account_unknown') throw error;
      result = { revocation: 'already_invalid', clearedLocally: true };
    }
    if (result.clearedLocally) {
      connectionRevision += 1;
      issue = undefined;
      await savePointer(pointer.clientId, true);
    }
    await loadSession();
    await queueChange();
    return result;
  }

  return {
    async accessToken() {
      if (!(await mayConnect())) throw new ChatgptUnavailableError();
      if (policy === undefined) return accessToken();
      // Another local host-owned runtime asks: it is a harness, and the policy judges it too.
      const granted = await policy.admit(CHATGPT_CONNECTION_ID, 'harness');
      if (granted.ok) return granted.handle.reveal() ?? '';
      if (granted.credentialError !== undefined) throw granted.credentialError;
      throw new ChatgptEligibilityError(granted.explanation);
    },
    async status() {
      if (!(await mayConnect()))
        return {
          available: false,
          reason: 'deployment',
          pending: false,
          signedIn: false,
          models: [],
        };
      const current = await loadSession();
      const visible = explicitlySignedOut ? undefined : current;
      const attempt =
        pending === undefined ? lastAttempt : { id: pending.id, outcome: 'pending' as const };
      return {
        available: true,
        pending: pending !== undefined,
        signedIn: usable(visible) && issue !== 'not-eligible' && eligible,
        ...(usable(visible) && !eligible && denied !== undefined ? { denied } : {}),
        ...(visible?.email === undefined ? {} : { email: visible.email }),
        ...(visible === undefined ? {} : { planUse: visible.planUse }),
        ...(visible?.signedIn === false ? { expired: true } : {}),
        ...(issue === undefined || !usable(visible) ? {} : { issue }),
        ...(attempt === undefined ? {} : { attempt }),
        models: [...(models ?? [])],
      };
    },
    async startSignIn() {
      if (!(await mayConnect())) throw new ChatgptUnavailableError();
      // One start at a time, so a second window's start finds the first one's attempt to close.
      return inOrder(start);
    },
    signInPage(attemptId) {
      const waiting = pending;
      if (!available || waiting?.id !== attemptId || waiting.completing) return null;
      return { authorizationUrl: waiting.authorizationUrl, attemptId };
    },
    async cancelSignIn(attemptId) {
      if (!available) throw new ChatgptUnavailableError();
      const waiting = pending;
      if (waiting?.id !== attemptId || waiting.completing) return;
      pending = undefined;
      lastAttempt = { id: waiting.id, outcome: 'failed' };
      await discard(waiting);
    },
    async signOut() {
      if (!(await mayConnect())) throw new ChatgptUnavailableError();
      return inOrder(performSignOut);
    },
    hostProviders() {
      if (!available || models === undefined) return [];
      const signedIn = usable(session) && issue !== 'not-eligible' && eligible;
      const expired = !explicitlySignedOut && session?.signedIn === false;
      return [
        {
          plugin: CHATGPT_PROVIDER,
          name: CHATGPT_PROVIDER,
          definition,
          configuration: undefined,
          rows: models.map((model) => planRow(model, signedIn, freshness, expired)),
          secretKey: undefined,
          signedIn,
          showModelsWhenUnavailable: expired,
        },
      ];
    },
    async refresh() {
      if (!available) return;
      if (usable(await loadSession())) await fetchModels();
    },
    attach(apply) {
      applyChange = apply;
    },
    idle,
    async close() {
      closed = true;
      await operations;
      const waiting = pending;
      if (waiting !== undefined) await discard(waiting);
      await idle();
    },
  };
}
