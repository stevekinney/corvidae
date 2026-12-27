/**
 * The host's ChatGPT plan (COR-3127, COR-3248): signs a person in with ChatGPT, keeps the credential
 * renewed in the home's storage, and contributes the plan's models as the `chatgpt` provider,
 * which asks for a fresh token on every request, so the plan, never an API key, pays for an agent
 * turn. The credential is the host's: the plugin contract is unchanged and no plugin sees a token.
 *
 * The lifecycle is the shared account workflow (`createChatgptAccount` of
 * `@lostgradient/chatgpt-sign-in`) over the sealed store of `@lostgradient/model-connections`; this
 * module keeps what is the host's own: the local callback listener, the route-facing status, the
 * eligibility policy, the provider and its rows, and the reconciliation of overlapping operations.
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
 * - **Authority is read fresh.** The host's epoch (`createChatgptAccountBridge`) advances on every
 *   sign-in, sign-out and reauthorization. An operation that straddles an advance publishes
 *   nothing: a late refresh cannot undo a sign-out, and a list fetched before one cannot make the
 *   connection usable. What a row says is recomputed from the account after the last await.
 * - **Overlapping reads publish in the order they began.** The saved account and the eligibility
 *   decision are each read outside any queue, so a late answer never replaces that of a
 *   later-begun read. A read that a sign-in or a sign-out overtook is made once more.
 * - **An account that cannot be read is unknown, not signed out.** A failed read never replaces
 *   what was last read, and outranks no read that succeeded; the status says `accountUnknown`,
 *   and nothing is offered on it.
 * - **A pending sign-in lives in memory,** with its loopback listener. A second start closes the
 *   first; a restart leaves nothing pending.
 * - **No token leaves.** A token is passed to the provider factory and nowhere else. A failure
 *   keeps only a typed error whose message holds no token, and nothing here logs one.
 *
 * @module chatgpt-plan
 */

import {
  ChatgptAccountError,
  ChatgptSignInError,
  createChatgptAccount,
  parseAccountPointer,
  type AccountSignInOutcome,
  type AccountTransition,
  type AccountView,
  type ChatgptAccount,
  type CredentialStore,
  type FetchImplementation,
  type SignOutResult,
} from '@lostgradient/chatgpt-sign-in';
import {
  startLoopbackListener,
  type LoopbackListener,
  type LoopbackListenerOptions,
} from '@lostgradient/chatgpt-sign-in/loopback-listener';
import {
  explain,
  type HostEligibility,
  type HostWorkload,
  type SafeExplanation,
} from '@lostgradient/host-eligibility';
import {
  createMemoryDiscoveryCache,
  createModelDiscovery,
  DiscoveryFailure,
  parseModelConnection,
  type ModelConnection,
} from '@lostgradient/model-connections';
import {
  createChatgptAccountBridge,
  createMemoryAccountEpoch,
} from '@lostgradient/model-connections/chatgpt-account';
import {
  createOpenAIResponsesProvider,
  createOpenAIResponsesProviderStream,
  isOpenAIPlanError,
  listOpenAIPlanModels,
  OPENAI_REASONING_MODELS,
  OpenAIPlanError,
  openAIResponsesRows,
  resolveOpenAIEffort,
  type OpenAIPlanModel,
} from '@lostgradient/operative-openai';
import {
  createOpenAIResponsesConnection,
  OpenAIConnectionError,
  type OpenAIResponsesConnection,
} from '@lostgradient/operative-openai/connection';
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

import { billedTo } from './billed-response.ts';
import type { HostContributedProvider } from './provider-manager.ts';
import { missingModelMessage } from './providers.ts';

/** The provider's name, which a catalog row's `provider` and an agent file's `model` prefix use. */
const CHATGPT_PROVIDER = 'chatgpt';

/** The connection the host's eligibility policy names the plan by when the host names no other (COR-3221). */
export const CHATGPT_CONNECTION_ID = 'chatgpt-plan';

/** The store key of the list of models: the host's own record, beside the account's. */
const CATALOG_KEY = 'chatgpt-plan-catalog';
/** The store key of the label a runtime the account is lent to keys its own records by. */
const REVISION_LABEL_KEY = 'chatgpt-plan-revision';
/** The account workflow's pointer record, where an older host also kept the list. */
const ACCOUNT_POINTER_KEY = 'chatgpt-account';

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

/** The account refusals after which the person signs in again. */
const SIGN_IN_AGAIN_REASONS: ReadonlySet<string> = new Set([
  'reauthorize',
  'not_signed_in',
  'signed_out',
  'plan_not_granted',
]);

/** A sign-out that took, but left a record an older build could still read. */
export class ChatgptOlderRecordError extends Error {
  constructor(cause: unknown) {
    super('You are signed out, but an older copy of the sign-in remains. Sign out again.', {
      cause,
    });
    this.name = 'ChatgptOlderRecordError';
  }
}

/** A change to the plan on a host that does not offer it: a hosted one, or a remote home. */
export class ChatgptUnavailableError extends Error {
  /** Why: the deployment does not offer the plan, as every locked write reports. */
  readonly reason = 'deployment' as const;

  constructor() {
    // The words the Models settings page shows (`chatgpt-provider-row.svelte`).
    super(
      'ChatGPT sign-in needs Interborough running on your own computer, so it is unavailable on this host.',
    );
    this.name = 'ChatgptUnavailableError';
  }
}

/** What a run says when the plan could not be checked for a reason that passes. */
const CHATGPT_RETRY_MESSAGE = CHATGPT_RUN_FAILURE['try-again'];

/**
 * Who a policy of the plan judges for: its own chats, which any failure stops, or a runtime the
 * plan's token is lent to, which only a rejected sign-in stops.
 */
type ChatgptPlanUse = 'chats' | 'lent';

/** The record of rejected sign-ins within the plan's eligibility state. */
const CHATGPT_REJECTIONS = 'chatgpt-sign-in';

/**
 * How the plan's policy records a failure: every one spends the chats' selection, unless that
 * selection was replaced since the call began, and a rejected sign-in is recorded apart too.
 */
export function chatgptFailureRecords(use: ChatgptPlanUse) {
  return {
    ignoreReplaced: true,
    rejections: { scope: CHATGPT_REJECTIONS, judged: use === 'lent' },
  } as const;
}

/**
 * A call the host's eligibility policy refused (COR-3221). The message says what to do and holds
 * no account, credential or provider text; `explanation` is the class of cause as a code.
 */
class ChatgptEligibilityError extends Error {
  readonly explanation: SafeExplanation;

  constructor(explanation: SafeExplanation, message: string) {
    super(message);
    this.name = 'ChatgptEligibilityError';
    this.explanation = explanation;
  }
}

/** What `GET /host/chatgpt` answers. No field holds a token. */
export type ChatgptStatus = {
  /** False on a remote home, with `reason`. */
  readonly available: boolean;
  /** Why the plan is not available: a remote home is `deployment`. Absent when it is available. */
  readonly reason?: 'deployment';
  /**
   * The saved account could not be read, or kept changing: nobody is known to be signed in or out.
   * Absent otherwise.
   */
  readonly accountUnknown?: true;
  /**
   * Why a signed-in plan cannot be used now, as a class of cause (COR-3221): `selection` says
   * sign in again to choose the plan. Absent when the plan is usable.
   */
  readonly denied?: SafeExplanation;
  /** Whether a sign-in the host started is waiting for its callback. */
  readonly pending: boolean;
  /** The sign-in under way, or else the last one and how it ended. */
  readonly attempt?: { readonly id: string; readonly outcome: 'pending' | 'completed' | 'failed' };
  /** Whether the saved sign-in stopped working, so the person signs in again. */
  readonly expired?: boolean;
  /** What a call to the plan last failed on that the person can see to. */
  readonly issue?: 'usage-limit' | 'not-eligible';
  /** Whether the plan can be used now: signed in, with the plan granted. */
  readonly signedIn: boolean;
  /** The saved account's email address, when the issuer reported one. */
  readonly email?: string;
  /** Whether the saved account grants plan use; `not_granted` counts as not signed in. */
  readonly planUse?: 'granted' | 'not_granted';
  /** The plan's models from the last successful list. */
  readonly models: readonly OpenAIPlanModel[];
};

/** What {@link createChatgptPlan} reads. */
export type ChatgptPlanOptions = {
  /** Whether this host has a writable local home that can hold credentials. */
  readonly available: boolean;
  /** Where the credential is kept: the sealed sign-in store of `@lostgradient/model-connections`. */
  readonly store: CredentialStore;
  /**
   * Removes the older records the store's own now supersede, and rejects when one is still
   * readable. A sign-out calls it and reports the failure.
   */
  readonly removeSupersededRecords?: () => Promise<void>;
  /**
   * Whose account it is: the host's owner and the installation it runs in. Every read of the
   * host's authority names them, and the workflow refuses an answer that names others.
   */
  readonly scope?: { readonly owner: string; readonly installation: string };
  /** The identifier the eligibility policy and the registry name this connection by. */
  readonly connectionId?: string;
  /** The canonical descriptor of the connection at a revision. Defaults to a local plan descriptor. */
  readonly describeConnection?: (revision: number) => ModelConnection;
  /** Reaches the issuer. Defaults to the global `fetch`. */
  readonly issuerFetch?: FetchImplementation;
  /** Reaches the plan's model list. Defaults to the global `fetch`. */
  readonly planFetch?: FetchImplementation;
  /** Where plan requests and the model list go. Defaults to the plan's own endpoint. */
  readonly planBaseURL?: string;
  /** Bounds a refresh, including obtaining the access token. */
  readonly modelListSignal?: () => AbortSignal;
  /** A streaming client to send plan requests with, for a test. Defaults to the SDK's. */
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
   * recorded durably. It is built once for the chats and once for what the token is lent to.
   */
  readonly eligibility: (
    binding: ChatgptEligibilityBinding,
    use: ChatgptPlanUse,
  ) => HostEligibility;
  /**
   * Who started a call, read from the host's own record of the run (`runId` is the generate
   * context's, never a caller's claim). Defaults to a direct call.
   */
  readonly workload?: (runId: string | undefined) => Promise<HostWorkload>;
  /**
   * Whether the member a call runs for may use this connection (COR-3235), read again at each
   * judgement. Absent where the home has one person, who may.
   */
  readonly mayUse?: (runId: string | undefined) => Promise<boolean>;
  /**
   * Whether the member a call runs for may know of the plan at all. One who may not gets what a home
   * with no plan answers, whatever state the plan is in. Absent where the home has one person.
   */
  readonly mayKnow?: (runId: string | undefined) => Promise<boolean>;
  /** What a refused run says of why, or `undefined` to say no more than any refusal does. */
  readonly refusalMessage?: (runId: string | undefined) => Promise<string | undefined>;
  /**
   * Records whose sign-in this attempt was, before the account is used. A rejection revokes and
   * clears the sign-in, as a selection that could not be recorded does. `saved` reads whether the
   * credential this attempt saved is still held, and answers `undefined` when that cannot be told.
   * `unconfirmed` says nothing was recorded for that reason: the credential is kept, no selection
   * is made and the attempt fails.
   */
  readonly onSignedIn?: (
    attemptId: string,
    saved: () => Promise<boolean | undefined>,
  ) => Promise<'unconfirmed' | undefined>;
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
  /**
   * The status with nothing of an account: whether a sign-in is offered, and the sign-in under way.
   * It reads no saved account and asks the plan nothing, so it answers a caller who may not.
   */
  attemptStatus(): Promise<ChatgptStatus>;
  /** Supplies a renewed bearer credential to another local host-owned runtime. */
  accessToken(): Promise<string>;
  /**
   * A counter of this process that advances on every sign-in, sign-out and reauthorization, and
   * not on a token renewal.
   */
  revision(): number;
  /**
   * The signed-in account another local host-owned runtime runs as, or `undefined` when there is
   * none or it cannot be read. `label` is a saved, non-secret value that changes on every sign-in,
   * sign-out and reauthorization; it is `undefined` when the saved record cannot be read.
   */
  lentIdentity(): Promise<
    { readonly accountId: string; readonly label: string | undefined } | undefined
  >;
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

/**
 * The saved list of the plan's models, version 1:
 * `{ version, subject, freshness, models: [{ slug, displayName }] }`, those fields and no other.
 */
type CachedPlanCatalog = {
  readonly subject: string;
  readonly freshness: string;
  readonly models: readonly OpenAIPlanModel[];
};

/** Whether `value` is an object whose own properties are exactly `names`. */
function hasExactly(value: unknown, names: readonly string[]): value is object {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === names.length &&
    names.every((name) => Object.hasOwn(value, name))
  );
}

/** A stored list of models, or `undefined` when it is anything but a version 1 record. */
function cachedPlanCatalog(value: unknown): CachedPlanCatalog | undefined {
  if (!hasExactly(value, ['version', 'subject', 'freshness', 'models'])) return undefined;
  const subject: unknown = Reflect.get(value, 'subject');
  const freshness: unknown = Reflect.get(value, 'freshness');
  const listed: unknown = Reflect.get(value, 'models');
  if (Reflect.get(value, 'version') !== 1 || typeof subject !== 'string') return undefined;
  if (typeof freshness !== 'string' || !Array.isArray(listed)) return undefined;
  const rows: OpenAIPlanModel[] = [];
  for (const model of listed as unknown[]) {
    if (!hasExactly(model, ['slug', 'displayName'])) return undefined;
    const slug: unknown = Reflect.get(model, 'slug');
    const displayName: unknown = Reflect.get(model, 'displayName');
    if (typeof slug !== 'string' || typeof displayName !== 'string') return undefined;
    rows.push({ slug, displayName });
  }
  return { subject, freshness, models: rows };
}

/** Whether a stored list was written by a newer version, which this one never replaces. */
function isNewerCatalog(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || !Object.hasOwn(value, 'version')) return false;
  const version: unknown = Reflect.get(value, 'version');
  return typeof version === 'number' && version > 1;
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
  shownWhileUnavailable: boolean,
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
    ...(shownWhileUnavailable ? { showWhileUnavailable: true as const } : {}),
    health: 'unknown',
    source: 'provider-reported',
    freshness,
  });
}

/** The plan's descriptor when the host supplies none: a local plan connection of the given scope. */
function defaultDescriptor(
  id: string,
  scope: { readonly owner: string; readonly installation: string },
  revision: number,
): ModelConnection {
  const parsed = parseModelConnection({
    version: 1,
    id,
    workspace: scope.installation,
    owner: 'user',
    ownerId: scope.owner,
    audience: scope.installation,
    runtime: 'local',
    auth: 'plan',
    billing: 'plan',
    purpose: 'model-inference',
    reference: 'chatgpt-account',
    revision,
  });
  if (!parsed.ok) throw new Error('The plan connection is not a valid descriptor.');
  return parsed.value;
}

/** What the sign-in and refresh errors of the account workflow surface as to a provider. */
function asSignInError(error: unknown): unknown {
  if (!(error instanceof ChatgptAccountError)) return error;
  if (SIGN_IN_AGAIN_REASONS.has(error.reason))
    return new ChatgptSignInError(
      'sign_in_again',
      'Sign in with ChatGPT first.',
      false,
      error.reason === 'not_signed_in' ? { reason: 'account_unknown' } : {},
    );
  return new ChatgptSignInError('retryable', 'The ChatGPT credential could not be read now.', true);
}

/**
 * Orders the answers of overlapping reads of one piece of shared state. Call it as a read begins;
 * the function it returns says, once the answer is in, whether to publish it: not after a
 * later-begun read has published. A later read still in flight drops nothing. An answer that
 * learned nothing does not `advance` the order, so an earlier-begun success still publishes.
 */
function publicationOrder(): () => (advance?: boolean) => boolean {
  let begun = 0;
  let published = 0;
  return () => {
    const turn = (begun += 1);
    return (advance = true) => {
      if (turn < published) return false;
      if (advance) published = turn;
      return true;
    };
  };
}

/** Create the plan of a home. */
export function createChatgptPlan(options: ChatgptPlanOptions): ChatgptPlan {
  const { available } = options;
  const now = options.now ?? (() => Date.now());
  const store = options.store;
  const scope = options.scope ?? { owner: 'anonymous:local', installation: 'local' };
  const connectionId = options.connectionId ?? CHATGPT_CONNECTION_ID;
  const describeConnection =
    options.describeConnection ??
    ((revision: number) => defaultDescriptor(connectionId, scope, revision));
  const issuerFetch = options.issuerFetch ?? ((input, init) => fetch(input, init));
  const startListener = options.startListener ?? startLoopbackListener;

  // What the host knows now, in memory: the saved account's view, the last list and its freshness.
  let view: AccountView | undefined;
  /** The `connectionRevision` under which the read that published `view` began. */
  let viewRevision = 0;
  /** Whether the latest answer could not read the account. `view` keeps the last one that could. */
  let unreadable = false;
  /** Whether the account was usable when the host last took the rows; unset while it takes them. */
  let offered: boolean | undefined;
  /** Reads of the account's records that rejected, which the workflow reports as an expiry. */
  let failedReads = 0;
  const sessionOrder = publicationOrder();
  const decisionOrder = publicationOrder();
  let models: readonly OpenAIPlanModel[] | undefined;
  let freshness = new Date(now()).toISOString();
  type Pending = { readonly id: string; readonly authorizationUrl: string };
  let pending: Pending | undefined;
  let lastAttempt: ChatgptStatus['attempt'];
  let issue: ChatgptStatus['issue'];
  /** Changes whenever a sign-in, a sign-out or a reauthorization changes the credential. */
  let connectionRevision = 0;
  let applyChange: (() => Promise<unknown>) | undefined;
  const changes = new Set<Promise<unknown>>();
  let closed = false;

  // The host's eligibility policy over this plan (COR-3221). What it last decided is held for the
  // synchronous catalog; every call is judged again when it runs.
  const binding: ChatgptEligibilityBinding = {
    account: () => view?.accountId,
    revision: () => connectionRevision,
    readCredential: () => accessToken(),
  };
  const policy = options.eligibility(binding, 'chats');
  const lending = options.eligibility(binding, 'lent');
  const workload = options.workload ?? (() => Promise.resolve('direct' as const));
  let eligible = false;
  let denied: SafeExplanation | undefined;

  /** Asks the policy again, with the same function a call is gated by. Any failure denies. */
  async function refreshEligibility(): Promise<void> {
    const publishes = decisionOrder();
    let allowed = false;
    let refusal: SafeExplanation | undefined = 'unavailable';
    try {
      const decision = await policy.decide(connectionId, 'direct');
      allowed = decision.eligible;
      refusal = decision.eligible ? undefined : decision.explanation;
    } catch {
      // The denial above stands.
    }
    if (!publishes()) return;
    eligible = allowed;
    denied = refusal;
  }

  /** Whether a person may connect or disconnect the plan here: the home can hold it and the policy allows it. */
  async function mayConnect(): Promise<boolean> {
    if (!available) return false;
    try {
      return await policy.canConnect(connectionId);
    } catch {
      return false;
    }
  }

  const usable = (candidate: AccountView | undefined): boolean => candidate?.state === 'signed-in';
  const usableNow = (): boolean => !unreadable && usable(view);

  // The host's authority over the one connection. Its epoch stands still: what an operation must
  // not straddle is a change of the credential, which advances the connection's revision (read by
  // discovery) and is written to the pointer (read again after every renewal and list).
  const bridge = createChatgptAccountBridge({
    scope,
    epoch: createMemoryAccountEpoch(),
    facts: async () => ({ revoked: false, deploymentAvailable: await mayConnect() }),
    connection: () => Promise.resolve(describeConnection(connectionRevision + 1)),
    // Nothing is served from the cache: every read asks the plan again, under the revision.
    invalidate: () => undefined,
    discoveryScope: {
      workspace: describeConnection(1).workspace,
      principal: scope.owner,
      connectionId,
    },
  });

  /** Makes the host serve what changed, without making the caller wait for it. */
  function queueChange(): Promise<void> {
    offered = undefined;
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

  /** Set when a new label could not be saved: the saved one names an earlier credential. */
  let labelStale = false;

  /** Saves a new label. It runs before a change this host starts, so a crash leaves no old one. */
  async function rotateLabel(): Promise<void> {
    try {
      const stored = await store.read(REVISION_LABEL_KEY);
      const written = await store.write(
        REVISION_LABEL_KEY,
        { version: 1, label: crypto.randomUUID() },
        stored?.revision,
      );
      labelStale = !written.ok;
    } catch {
      labelStale = true;
    }
  }

  /** The saved label, saving the first one. A record of any other shape is `undefined`. */
  async function revisionLabel(): Promise<string | undefined> {
    if (labelStale) await rotateLabel();
    if (labelStale) return undefined;
    try {
      let stored = await store.read(REVISION_LABEL_KEY);
      if (stored === undefined) {
        await rotateLabel();
        stored = await store.read(REVISION_LABEL_KEY);
      }
      const value = stored?.value;
      if (!hasExactly(value, ['version', 'label']) || Reflect.get(value, 'version') !== 1)
        return undefined;
      const label: unknown = Reflect.get(value, 'label');
      return typeof label === 'string' && label !== '' ? label : undefined;
    } catch {
      return undefined;
    }
  }

  function onTransition(transition: AccountTransition): void {
    if (
      transition.kind === 'signed-in' ||
      transition.kind === 'signed-out' ||
      transition.kind === 'reauthorize'
    ) {
      // Synchronous, before any listener of the host can read the credential again.
      connectionRevision += 1;
      const rotated = rotateLabel();
      changes.add(rotated);
      void rotated.finally(() => changes.delete(rotated));
    }
  }

  /** The signal bounding the list being fetched now. */
  let listSignal: AbortSignal | undefined;

  const account: ChatgptAccount<readonly OpenAIPlanModel[]> = createChatgptAccount<
    readonly OpenAIPlanModel[]
  >({
    scope,
    store: {
      ...store,
      read: (key) =>
        store.read(key).catch((error: unknown) => {
          failedReads += 1;
          throw error;
        }),
    },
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
    authority: () => bridge.authority(),
    listen: ({ signal }) => startListener({ ...options.listener, signal }),
    notify: onTransition,
    fetchCatalog: (token, signal) => {
      const bound = listSignal === undefined ? signal : AbortSignal.any([signal, listSignal]);
      // A refresh that was released while it waited for the token sends nothing.
      bound.throwIfAborted();
      return listOpenAIPlanModels({
        token,
        ...(options.planFetch === undefined ? {} : { fetch: options.planFetch }),
        ...(options.planBaseURL === undefined ? {} : { baseURL: options.planBaseURL }),
        signal: bound,
      });
    },
  });
  /** The names the plan gave its models, which the shared catalog does not carry. */
  const displayNames = new Map<string, string>();

  // The shared discovery owns what is published: it asks the host's authority before the list and
  // again when it arrives, and serves nothing fetched under an earlier epoch. The list itself is
  // read through the account workflow, which renews the token and reads the pointer again.
  const discovery = createModelDiscovery({
    authority: bridge.discoveryAuthority(account),
    provider: {
      async discover() {
        const listed = await account.refreshCatalog();
        if (!listed.ok) throw new DiscoveryFailure('unreachable');
        for (const model of listed.catalog) displayNames.set(model.slug, model.displayName);
        return {
          models: [...new Set(listed.catalog.map((model) => model.slug))].map((id) => ({
            id,
            capabilities: ['responses'],
          })),
          health: 'healthy',
        };
      },
    },
    cache: createMemoryDiscoveryCache(),
    clock: { now },
    // Every refresh asks the plan again: a person's refresh is never answered from memory.
    freshForMilliseconds: 0,
    quotaStaleAfterMilliseconds: 0,
  });

  /** One read of the plan's list under the host's current authority. */
  function discover(): ReturnType<typeof discovery.read> {
    const connection = describeConnection(connectionRevision + 1);
    return discovery.read(connection, {
      principal: scope.owner,
      workspace: connection.workspace,
      deployment: connection.audience,
      operation: 'model.discover',
    });
  }

  /**
   * The list an older host kept in the account pointer (COR-3127), read only until this host
   * saves a record of its own. The older bytes are never rewritten here.
   */
  async function pointerCatalog(): Promise<CachedPlanCatalog | undefined> {
    const pointer = await store.read(ACCOUNT_POINTER_KEY);
    const value = pointer?.value;
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, 'catalog'))
      return undefined;
    const listed: unknown = Reflect.get(value, 'catalog');
    if (typeof listed !== 'object' || listed === null) return undefined;
    return cachedPlanCatalog({ ...listed, version: 1 });
  }

  /**
   * The list of models kept beside the credential, so the rows of the account that stopped working
   * come back after a restart. It is the host's record of its own, never read as authority.
   */
  async function readCatalog(subject: string | undefined): Promise<void> {
    try {
      const stored = await store.read(CATALOG_KEY);
      const cached =
        stored === undefined ? await pointerCatalog() : cachedPlanCatalog(stored.value);
      // An expired sign-in names no account: its own list is shown, and the next fetch replaces it.
      if (cached === undefined || (subject !== undefined && cached.subject !== subject)) return;
      // A list fetched while this one was being read is newer.
      if (models !== undefined) return;
      models = cached.models;
      freshness = cached.freshness;
    } catch {
      // No cached list: the next fetch makes one.
    }
  }

  async function saveCatalog(
    subject: string,
    listed: readonly OpenAIPlanModel[],
    at: string,
    revision: number,
  ): Promise<void> {
    try {
      const stored = await store.read(CATALOG_KEY);
      // A sign-in or a sign-out since the list arrived may have saved a newer one, which this
      // read's revision would let the write replace.
      if (revision !== connectionRevision) return;
      if (isNewerCatalog(stored?.value)) return;
      const cached = cachedPlanCatalog(stored?.value);
      if (cached?.subject === subject && JSON.stringify(cached.models) === JSON.stringify(listed))
        return;
      await store.write(
        CATALOG_KEY,
        { version: 1, subject, freshness: at, models: listed },
        stored?.revision,
      );
    } catch {
      // The list stays in memory; the next fetch saves it.
    }
  }

  /**
   * The saved account from storage alone, or `undefined` when it cannot be told. The workflow
   * answers `reauthorize` with no email for a credential record it failed to read, and `none` for
   * a pointer it cannot parse: neither says who is signed in.
   */
  async function readAccount(): Promise<AccountView | undefined> {
    const failures = failedReads;
    try {
      const next = await account.active();
      if (next.state === 'unavailable') return undefined;
      if (next.state === 'reauthorize' && next.email === undefined && failedReads !== failures)
        return undefined;
      if (next.state === 'none') {
        const pointer = await store.read(ACCOUNT_POINTER_KEY);
        if (pointer !== undefined && !parseAccountPointer(pointer.value).ok) return undefined;
      }
      return next;
    } catch {
      return undefined;
    }
  }

  /** Reads the saved account and judges it. One that cannot be read is no session to use. */
  async function readSession(): Promise<void> {
    const revision = connectionRevision;
    const publishes = sessionOrder();
    const next = await readAccount();
    if (publishes(next !== undefined)) {
      unreadable = next === undefined;
      if (next !== undefined) {
        view = next;
        viewRevision = revision;
      }
    }
    // One account per home: signing in again as another is refused, so a list once held stays
    // this account's.
    if (models === undefined && (view?.accountId !== undefined || view?.state === 'reauthorize'))
      await readCatalog(view.accountId);
    await refreshEligibility();
  }

  /**
   * The saved account's view under the current credential. A sign-in or a sign-out during the read
   * means one more read and no further: if the credential changed again and nothing newer has
   * answered, or the account cannot be read, it is unknown.
   */
  async function loadSession(): Promise<AccountView | undefined> {
    const revision = connectionRevision;
    await readSession();
    if (revision !== connectionRevision) await readSession();
    return !unreadable && viewRevision === connectionRevision ? view : undefined;
  }

  /** The access token of the saved account, renewed first when it is in the renewal window. */
  async function accessToken(): Promise<string> {
    try {
      return await account.accessToken();
    } catch (error) {
      if (error instanceof ChatgptAccountError && SIGN_IN_AGAIN_REASONS.has(error.reason)) {
        // The credential is no longer usable: the rows say so from the next load on. A call made
        // while the plan is already unusable changes nothing, so it does not touch the catalog.
        const was = usable(view);
        await loadSession();
        if (usable(view) !== was) void queueChange();
      }
      throw asSignInError(error);
    }
  }

  async function fetchModels(): Promise<void> {
    const signal = options.modelListSignal?.() ?? AbortSignal.timeout(LIST_TIMEOUT_MILLISECONDS);
    const aborted = Promise.withResolvers<never>();
    const stop = () => aborted.reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    listSignal = signal;
    try {
      signal.throwIfAborted();
      if (view?.state !== 'signed-in') return;
      const subject = view.accountId;
      const revision = connectionRevision;
      // Under a policy the list is a call like any other: a denied plan sends no request, and the
      // previous list stands.
      const decision = await Promise.race([policy.decide(connectionId, 'direct'), aborted.promise]);
      if (!decision.eligible) return;
      const result = await Promise.race([discover(), aborted.promise]);
      // A list that straddled a sign-out, a reauthorization or another account is `ok: false`.
      // Nothing is awaited between that answer and the assignment below.
      if (!result.ok) return;
      models = result.catalog.models.map(({ id }) => ({
        slug: id,
        displayName: displayNames.get(id) ?? id,
      }));
      freshness = new Date(now()).toISOString();
      if (subject !== undefined) await saveCatalog(subject, models, freshness, revision);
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
      const response = await billedTo('plan', generate);
      if (revision === connectionRevision && signal?.aborted !== true) {
        const changed = issue !== undefined;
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
        // A limit changes what the catalog shows too, and may be met after the refusal it caused
        // has already republished.
        const changed = issue !== recovery;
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

  /** The options the model rows' descriptors are read from. No call is sent with them. */
  function providerOptions(model: string) {
    return {
      model,
      token: accessToken,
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

  /** Every request of a call to the plan goes through the host's own `fetch`. */
  const planFetch = (input: string, init?: RequestInit) =>
    (options.planFetch ?? fetch)(input, init);

  /** What a refused or failed call surfaces as, after the account and the catalog are read again. */
  async function connectionFailure(
    reason: string,
    detail: OpenAIConnectionError['detail'],
    credentialError: unknown,
    failure: unknown,
  ): Promise<unknown> {
    // A call refused while the plan was already unusable changes nothing the catalog shows.
    const wasUsable = usable(view);
    await loadSession();
    if (wasUsable) void queueChange();
    // An account that is no longer signed in is told to sign in again, not that the call was refused.
    if (!usable(view)) return tokenFailure(asSignInError(new ChatgptAccountError('not_signed_in')));
    if (reason === 'provider-failure') {
      const { kind } = detail;
      // The plan's own error, rebuilt from what the connection entry kept of it: no vendor text.
      // With no kind, a request was refused before it was sent or ended unexplained.
      if (kind === undefined) return refusedRequest(failure);
      return new OpenAIPlanError({
        kind,
        message: `[provider:openai] the plan request failed (${kind})`,
        cause: undefined,
        retryable: false,
        code: detail.vendorCode,
        statusCode: detail.statusCode,
        requestId: detail.requestId,
        param: detail.param,
        responseId: detail.responseId,
        usage: detail.usage,
      });
    }
    if (credentialError !== undefined) return tokenFailure(credentialError);
    return eligibilityError(explain(reason));
  }

  /**
   * The refusal of a call, worded so the run says what to do. A spent selection is re-armed by
   * signing in again, unless what spent it is the plan's usage limit. The other causes this home's
   * policy can name are read before a call is built (`mayConnect`), so they end in a retry.
   */
  function eligibilityError(explanation: SafeExplanation, why?: string): ChatgptEligibilityError {
    const spent = CHATGPT_RUN_FAILURE[issue === 'usage-limit' ? 'usage-limit' : 'sign-in-again'];
    const message = why ?? (explanation === 'selection' ? spent : CHATGPT_RETRY_MESSAGE);
    return new ChatgptEligibilityError(explanation, message);
  }

  /** A refusal that passes: nothing was sent, the selection stands and the same run can work. */
  function retryLater(): OpenAIPlanError {
    return new OpenAIPlanError({
      kind: 'unavailable',
      retryable: false,
      cause: undefined,
      message: CHATGPT_RETRY_MESSAGE,
    });
  }

  /** What a refusal of one request says, by the code the connection entry recorded for it. */
  function refusedRequest(failure: unknown): unknown {
    const code = failure instanceof OpenAIConnectionError ? failure.failure : undefined;
    if (code === 'operation-denied') return eligibilityError('selection');
    if (code === 'reauthorize' || code === 'account-changed')
      return tokenFailure(asSignInError(new ChatgptAccountError('not_signed_in')));
    if (code === 'runtime-unavailable') return retryLater();
    return failure;
  }

  /**
   * Runs one call of the plan through `operative-openai/connection` under the host's policy
   * (COR-3221): the entry admits the call and each request of it, reads the token from that
   * admission alone and records a failure with the host. A refusal makes no request and nothing
   * tries an API key.
   */
  async function dispatched<Result>(
    context: { readonly signal?: AbortSignal | undefined; readonly runId?: string | undefined },
    model: string,
    run: (connection: OpenAIResponsesConnection<ModelConnection>) => Promise<Result>,
  ): Promise<Result> {
    // Before anything of the plan's state is read, so no state can be told apart by the answer. A
    // read that fails is answered the same way.
    if ((await options.mayKnow?.(context.runId).catch(() => false)) === false) {
      // Marked where nothing serializes it, so it reads as a model the deployment lacks, and a
      // compaction can still tell that only this caller is refused.
      throw Object.defineProperty(
        new Error(missingModelMessage(CHATGPT_PROVIDER, model)),
        'withheldFromCaller',
        { value: true },
      );
    }
    const workloadNow = await workload(context.runId);
    let bound: Awaited<ReturnType<typeof policy.bind>>;
    const mayUse = options.mayUse;
    try {
      bound = await policy.bind(
        connectionId,
        workloadNow,
        mayUse === undefined ? undefined : () => mayUse(context.runId),
      );
    } catch {
      // The host could not read its own state: nothing was judged and nothing is spent.
      throw retryLater();
    }
    if (!bound.ok) {
      throw await connectionFailure(bound.reason, {}, undefined, undefined);
    }
    const connection = createOpenAIResponsesConnection({
      admission: bound.admission,
      connection: bound.connection,
      request: bound.request,
      fetch: planFetch,
      ...(options.planBaseURL === undefined ? {} : { planBaseURL: options.planBaseURL }),
    });
    try {
      return await run(connection);
    } catch (error) {
      if (!(error instanceof OpenAIConnectionError)) throw error;
      // The member may not use the plan: the account is not read again and no catalog change is
      // queued, as the failures below would.
      if (bound.notPermitted()) {
        const why = await options.refusalMessage?.(context.runId).catch(() => undefined);
        throw eligibilityError('permission', why);
      }
      // The person's own cancellation is theirs, not the plan's: nothing was recorded.
      if (error.reason === 'cancelled') {
        context.signal?.throwIfAborted();
        throw error;
      }
      // Before the account is read again: a read that just failed says nothing about the sign-in.
      const unread = bound.credentialError();
      const passing = bound.passing();
      if (passing === 'unread' || (unread instanceof ChatgptSignInError && unread.retryable))
        throw retryLater();
      // A credential that changed under the call asks to try again while it is still signed in.
      const failure = passing === 'changed' ? retryLater() : error;
      const reason = passing === 'changed' ? 'provider-failure' : error.reason;
      throw await connectionFailure(
        reason,
        passing === 'changed' ? {} : error.detail,
        unread,
        failure,
      );
    }
  }

  const definition: ProviderDefinition<typeof CHATGPT_PROVIDER, ProviderConfigurationBase> = {
    name: CHATGPT_PROVIDER,
    // Only the model is read: an API key can never reach the plan.
    generate(configuration) {
      const descriptors = createOpenAIResponsesProvider(providerOptions(configuration.model));
      return withBackendDescriptors<ReturnType<typeof createOpenAIResponsesProvider>>(
        (context) =>
          observe(context.signal, () =>
            dispatched(context, configuration.model, (connection) =>
              connection.generate({ model: configuration.model })(context),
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
            dispatched(context, configuration.model, (connection) =>
              connection.stream({ model: configuration.model })(context),
            ),
          ),
        readBackendDescriptors(descriptors),
      );
    },
  };

  /** What a settled sign-in leaves: the account loaded, the policy told, the list fetched. */
  async function afterSignIn(outcome: AccountSignInOutcome, attemptId: string): Promise<boolean> {
    if (outcome.status !== 'completed') return false;
    issue = undefined;
    await loadSession();
    // Signing in is the person's explicit choice of the plan: the host numbers it, and a
    // failure that spent an earlier choice stays spent until this one.
    try {
      const recorded = await options.onSignedIn?.(attemptId, async () => {
        const session = await loadSession();
        if (session === undefined) return undefined;
        const { state } = session;
        return state === 'signed-in' || state === 'plan-not-granted' || state === 'reauthorize';
      });
      // Unknown is not gone, so nothing is revoked; unconfirmed is not saved, so nothing is chosen.
      if (recorded === 'unconfirmed') return false;
      await policy.select(connectionId);
    } catch (error) {
      // No selection was recorded, so the credential just saved could never be used: revoke
      // and clear it.
      await account.signOut().catch(() => undefined);
      await loadSession();
      throw error;
    }
    await refreshEligibility();
    await fetchModels();
    await queueChange();
    return true;
  }

  async function startSignIn() {
    if (closed) throw new ChatgptSignInError('listener_closed', 'The host is closing.');
    await rotateLabel();
    let begun: Awaited<ReturnType<typeof account.begin>>;
    try {
      begun = await account.begin();
    } catch (error) {
      if (error instanceof ChatgptAccountError && error.reason === 'ineligible')
        throw new ChatgptUnavailableError();
      if (error instanceof ChatgptAccountError && error.reason === 'closed')
        throw new ChatgptSignInError('listener_closed', 'The host is closing.');
      throw new ChatgptSignInError('retryable', 'The sign-in could not be started.', true);
    }
    const attempt: Pending = { id: begun.attemptId, authorizationUrl: begun.authorizationUrl };
    pending = attempt;
    const done = begun.completion
      .then(async (outcome) => {
        let completed = false;
        try {
          completed = await afterSignIn(outcome, attempt.id);
        } catch {
          // Abandoned, closed, refused or failed: nothing was saved that was not before.
        }
        if (pending === attempt) {
          lastAttempt = { id: attempt.id, outcome: completed ? 'completed' : 'failed' };
          pending = undefined;
        }
        return completed;
      })
      .catch(() => false);
    changes.add(done);
    void done.finally(() => changes.delete(done));
    return { authorizationUrl: begun.authorizationUrl, attemptId: begun.attemptId };
  }

  async function idle(): Promise<void> {
    await account.idle();
    while (changes.size > 0) await Promise.all(changes);
  }

  return {
    async accessToken() {
      if (!(await mayConnect())) throw new ChatgptUnavailableError();
      // Another local host-owned runtime asks: it is a harness, and only a rejected sign-in stops it.
      const granted = await lending.admit(connectionId, 'harness');
      if (granted.ok) return granted.handle.reveal() ?? '';
      if (granted.credentialError !== undefined) throw granted.credentialError;
      throw eligibilityError(granted.explanation);
    },
    async attemptStatus() {
      if (!(await mayConnect()))
        return {
          available: false,
          reason: 'deployment',
          pending: false,
          signedIn: false,
          models: [],
        };
      const attempt =
        pending === undefined ? lastAttempt : { id: pending.id, outcome: 'pending' as const };
      return {
        available: true,
        pending: pending !== undefined,
        signedIn: false,
        ...(attempt === undefined ? {} : { attempt }),
        models: [],
      };
    },
    revision: () => connectionRevision,
    async lentIdentity() {
      if (!(await mayConnect())) return undefined;
      const current = await loadSession();
      if (current?.state !== 'signed-in' || current.accountId === undefined) return undefined;
      return { accountId: current.accountId, label: await revisionLabel() };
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
      // An expiry can be found by a read that tells nobody, so the poll that shows it takes the
      // models away, and one that shows the account back returns them, once for each change.
      if (current !== undefined && offered !== undefined && offered !== usable(current))
        void queueChange();
      const signedOut = current?.state === 'signed-out';
      const visible = signedOut ? undefined : current;
      const attempt =
        pending === undefined ? lastAttempt : { id: pending.id, outcome: 'pending' as const };
      return {
        available: true,
        pending: pending !== undefined,
        ...(current === undefined ? { accountUnknown: true as const } : {}),
        signedIn: usable(visible) && issue !== 'not-eligible' && eligible,
        ...(usable(visible) && !eligible && denied !== undefined ? { denied } : {}),
        ...(visible?.email === undefined ? {} : { email: visible.email }),
        ...(visible?.state === 'signed-in' ? { planUse: 'granted' as const } : {}),
        ...(visible?.state === 'plan-not-granted' ? { planUse: 'not_granted' as const } : {}),
        ...(visible?.state === 'reauthorize' ? { expired: true } : {}),
        ...(issue === undefined || !usable(visible) ? {} : { issue }),
        ...(attempt === undefined ? {} : { attempt }),
        models: [...(models ?? [])],
      };
    },
    async startSignIn() {
      if (!(await mayConnect())) throw new ChatgptUnavailableError();
      return startSignIn();
    },
    signInPage(attemptId) {
      const waiting = pending;
      if (!available || waiting?.id !== attemptId) return null;
      return { authorizationUrl: waiting.authorizationUrl, attemptId };
    },
    async cancelSignIn(attemptId) {
      if (!available) throw new ChatgptUnavailableError();
      const waiting = pending;
      if (waiting?.id !== attemptId) return;
      lastAttempt = { id: waiting.id, outcome: 'failed' };
      await account.cancel(attemptId);
    },
    async signOut() {
      if (!(await mayConnect())) throw new ChatgptUnavailableError();
      await rotateLabel();
      const result = await account.signOut();
      if (result.clearedLocally) {
        issue = undefined;
      }
      try {
        // An older build must not find the tokens of an account this one signed out: a removal
        // that fails is the sign-out's failure, and signing out again tries it again.
        if (result.clearedLocally)
          await options.removeSupersededRecords?.().catch((error: unknown) => {
            throw new ChatgptOlderRecordError(error);
          });
      } finally {
        await loadSession();
        await queueChange();
      }
      return result;
    },
    hostProviders() {
      offered = usableNow();
      if (!available || models === undefined) return [];
      const signedIn = usableNow() && issue !== 'not-eligible' && eligible;
      const expired = view?.state === 'reauthorize';
      // A limit passes, so a plan at its limit keeps its models on show, as an expired one does.
      // The limit is not stored: after a restart only the spent selection tells, and signing in
      // again is all it needs, so that keeps them too.
      const spent = issue === 'usage-limit' || (issue === undefined && denied === 'selection');
      const shown = expired || (usableNow() && spent);
      return [
        {
          plugin: CHATGPT_PROVIDER,
          name: CHATGPT_PROVIDER,
          definition,
          configuration: undefined,
          rows: models.map((model) => planRow(model, signedIn, freshness, shown)),
          secretKey: undefined,
          signedIn,
          showModelsWhenUnavailable: shown,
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
      await account.close();
      await idle();
    },
  };
}
