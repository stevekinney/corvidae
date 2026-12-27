/**
 * The host's side of the shared provider eligibility contract (COR-3221, over COR-3224's
 * `@lostgradient/model-connections` admission). One adapter answers four questions with one
 * decision function: may this host offer a connection (status and catalog), may a person connect
 * it, may a call run now (final admission), and what is recorded when a call fails.
 *
 * - **Trust is the host's.** The environment, the credential location, the owner, the workload and
 *   the account come from host state, never from a request, a URL or a browser. A caller's claim
 *   about any of them is passed to admission as a claim and denied when it differs.
 * - **Credential location stays a safety input.** A connection whose runtime is `local` is
 *   eligible only where the host can keep a local credential (`canStoreLocalCredential`), whatever
 *   a capability declaration says.
 * - **The durable record is one persisted format** (`EligibilityState`, version 1) under the key
 *   `eligibility-state` of the host's credential store: the host's selection counter, each
 *   connection's explicit selection, and the highest generation a failure spent in a scope. Every
 *   lookup reads it again; no copy lives in this object, so a new adapter over the same store
 *   refuses the same selections. A write is compare-and-swap and only raises a value.
 * - **A failure spends every selection that exists.** `recordFailure` raises the scope's blocked
 *   generation to the host's current generation. Only a new explicit {@link HostEligibility.select}
 *   re-arms a connection, and nothing here selects, retries or moves to another billing source. A
 *   host may name the codes that spend (`spendingFailures`); any other failure then records nothing.
 *   A policy that names `rejections` also records a `reauthorize` under a second scope, which a
 *   policy may be judged by alone: `blocked` gains a key, and the record stays version 1.
 * - **A denial is a safe code.** {@link SafeExplanation} names a class of cause; no credential,
 *   account detail or provider message is ever part of it.
 *
 * @module host-eligibility
 */

import { ChatgptSignInError, type CredentialStore } from '@lostgradient/chatgpt-sign-in';
import {
  createProviderAdmission,
  parseBillingSelection,
  type AdmissionReason,
  type AdmissionRecord,
  type AdmissionRequest,
  type AdmissionSnapshot,
  type BillingSelection,
  type CredentialReader,
  type ExecutionEnvironment,
  type ModelConnection,
  type ModelConnectionHandle,
  type ProviderAdmission,
  type ProviderCapability,
  type ProviderFailureCode,
  type ProviderRestriction,
  type WorkloadKind,
} from '@lostgradient/model-connections';

import { keepsLocalCredential } from './local-credential.ts';

/** Who started the call, as the host's own run record says: never a request field. */
export type HostWorkload = 'direct' | 'harness' | 'delegated' | 'scheduled';

/**
 * The environment the host confirms for the ChatGPT plan: `user-installation` only where the home
 * reports one person's machine held by one instance and can keep a local credential, never from
 * credential location alone. Residual limit: a hosted install that opens the local home type on a
 * writable disk reads as a user installation, because the repository has no other
 * deployment-mode source.
 */
export function installationEnvironment(
  capabilities: { readonly personalMachine: boolean; readonly sharedBetweenInstances: boolean },
  localCredentialStorage: boolean,
): 'user-installation' | undefined {
  return capabilities.personalMachine &&
    !capabilities.sharedBetweenInstances &&
    localCredentialStorage
    ? 'user-installation'
    : undefined;
}

/**
 * What started a run, read from the origin the host's own task record keeps for it (never from a
 * caller). A person's chat, a person, or the API is a direct call; a child an agent started, a
 * goal attempt or a workflow step is delegated; a schedule's fire, a trigger or the Bureau itself
 * is scheduled. A run whose record or origin the host cannot read is not guessed to be a person's:
 * it is treated as unattended.
 */
function workloadOfOrigin(kind: string | undefined): HostWorkload {
  switch (kind) {
    case 'chat':
    case 'person':
    case 'api':
      return 'direct';
    case 'agent':
    case 'agent-run':
    case 'goal':
    case 'parent':
      return 'delegated';
    default:
      return 'scheduled';
  }
}

/**
 * The workload of a model call, from the host's own task record of the run the generate context
 * names. No run is a direct call; a run the registry does not hold is unattended; a failed lookup
 * throws, so the call is refused rather than guessed.
 */
export function workloadOfRun(
  lookup: (
    runId: string,
  ) => Promise<{ readonly origin?: { readonly kind: string } | null } | undefined>,
): (runId: string | undefined) => Promise<HostWorkload> {
  return async (runId) => {
    if (runId === undefined) return 'direct';
    const record = await lookup(runId);
    return workloadOfOrigin(record?.origin?.kind);
  };
}

/**
 * How the host's four workloads map to the contract's two: a person is present for a direct
 * call or a harness a person started, and absent for delegated and scheduled work.
 */
const WORKLOAD_KINDS: Readonly<Record<HostWorkload, WorkloadKind>> = Object.freeze({
  direct: 'interactive',
  harness: 'interactive',
  delegated: 'unattended',
  scheduled: 'unattended',
});

/** The class of cause a person or a browser may be told. It names no account, credential or message. */
export type SafeExplanation =
  | 'deployment'
  | 'selection'
  | 'permission'
  | 'workload'
  | 'billing'
  | 'unsupported'
  | 'unavailable';

/** What the host stores for one scope and installation. The persisted format, version 1. */
type EligibilityState = {
  readonly version: 1;
  /** The host's own ordering counter: the generation of the newest selection it recorded. */
  readonly generation: number;
  /** Per scope (`principal`, `workspace`): the highest generation a failure has spent. */
  readonly blocked: ReadonlyMap<string, number>;
  /** Per connection: the person's current explicit selection. */
  readonly selections: ReadonlyMap<string, BillingSelection>;
};

/** A read of the record with the revision a write must name. */
type EligibilityRead = {
  readonly state: EligibilityState;
  readonly revision: string | undefined;
};

/** The authoritative store of {@link EligibilityState}. */
export type EligibilityStateStore = {
  /**
   * Reads the record. Throws when it cannot be read or does not parse, and
   * {@link NewerEligibilityRecordError} when it is a newer version's: a denial follows either.
   */
  read(): Promise<EligibilityRead>;
  /** Writes `state` only when the record still has `revision`. False means another write won. */
  write(state: EligibilityState, revision: string | undefined): Promise<boolean>;
};

/** The store key of the record in the host's credential store. */
const ELIGIBILITY_STATE_KEY = 'eligibility-state';

const EMPTY_STATE: EligibilityState = {
  version: 1,
  generation: 0,
  blocked: new Map(),
  selections: new Map(),
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The record was written by a newer version, which only that version may read or replace. */
export class NewerEligibilityRecordError extends Error {
  constructor() {
    super('The eligibility record was written by a newer version.');
    this.name = 'NewerEligibilityRecordError';
  }
}

function parseState(raw: unknown): EligibilityState {
  if (isPlainObject(raw) && Object.hasOwn(raw, 'version')) {
    const version = raw['version'];
    if (typeof version === 'number' && Number.isInteger(version) && version > 1)
      throw new NewerEligibilityRecordError();
  }
  if (!isPlainObject(raw) || !Object.hasOwn(raw, 'version') || raw['version'] !== 1) {
    throw new Error('The eligibility record is not readable.');
  }
  const generation = Object.hasOwn(raw, 'generation') ? raw['generation'] : undefined;
  const blocked = Object.hasOwn(raw, 'blocked') ? raw['blocked'] : undefined;
  const selections = Object.hasOwn(raw, 'selections') ? raw['selections'] : undefined;
  if (
    typeof generation !== 'number' ||
    !Number.isSafeInteger(generation) ||
    generation < 0 ||
    !isPlainObject(blocked) ||
    !isPlainObject(selections)
  ) {
    throw new Error('The eligibility record is not readable.');
  }
  const blockedMap = new Map<string, number>();
  for (const [scope, through] of Object.entries(blocked)) {
    if (typeof through !== 'number' || !Number.isSafeInteger(through) || through < 0) {
      throw new Error('The eligibility record is not readable.');
    }
    blockedMap.set(scope, through);
  }
  const selectionMap = new Map<string, BillingSelection>();
  for (const [connectionId, value] of Object.entries(selections)) {
    const parsed = parseBillingSelection(value);
    if (!parsed.ok) throw new Error('The eligibility record is not readable.');
    selectionMap.set(connectionId, parsed.value);
  }
  return { version: 1, generation, blocked: blockedMap, selections: selectionMap };
}

function serializeState(state: EligibilityState): unknown {
  return {
    version: 1,
    generation: state.generation,
    blocked: Object.fromEntries(state.blocked),
    selections: Object.fromEntries(state.selections),
  };
}

/** The record over the host's credential store, whose write is conditioned on the key's revision. */
export function createCredentialEligibilityStore(
  store: Pick<CredentialStore, 'read' | 'write'>,
  options: {
    /**
     * Connections whose identifier changed, by older identifier: a selection saved under the old
     * one is read as the new one's and is written under it with the next write. Nothing is
     * rewritten by a read, so an interrupted upgrade leaves the saved selection as it was.
     */
    readonly renamed?: Readonly<Record<string, string>>;
  } = {},
): EligibilityStateStore {
  const renamed = Object.entries(options.renamed ?? {});
  /** The selections of `state` with each older identifier read as its new one. */
  function renameSelections(state: EligibilityState): EligibilityState {
    let selections: Map<string, BillingSelection> | undefined;
    for (const [older, current] of renamed) {
      const held = (selections ?? state.selections).get(older);
      if (held === undefined || (selections ?? state.selections).has(current)) continue;
      selections ??= new Map(state.selections);
      selections.delete(older);
      selections.set(current, {
        ...held,
        connectionId: current,
        selectionId: `${current}:${held.generation}`,
      });
    }
    return selections === undefined ? state : { ...state, selections };
  }
  return {
    async read() {
      const stored = await store.read(ELIGIBILITY_STATE_KEY);
      return stored === undefined
        ? { state: EMPTY_STATE, revision: undefined }
        : { state: renameSelections(parseState(stored.value)), revision: stored.revision };
    },
    async write(state, revision) {
      const written = await store.write(ELIGIBILITY_STATE_KEY, serializeState(state), revision);
      return written.ok;
    },
  };
}

/** What the host holds about one connection now. */
type HostConnectionRecord = {
  /** The canonical descriptor; its revision changes when the host's credential changes. */
  readonly connection: ModelConnection;
  /** The provider's declaration, or `null` when the host has none. */
  readonly capability: ProviderCapability | null;
  /** The account the connection is bound to now, or `undefined` when none. */
  readonly accountId: string | undefined;
};

/** What {@link createHostEligibility} reads. */
type HostEligibilityOptions = {
  /**
   * The environment this host confirms for itself, from its own deployment configuration.
   * `undefined` means the host cannot confirm one, and every connection is denied as `deployment`.
   */
  readonly environment: ExecutionEnvironment | undefined;
  /** Whether the host can keep a renewable credential locally (`canStoreLocalCredential`). */
  readonly localCredentialStorage: boolean;
  /** The host's owner and workspace. */
  readonly principal: string;
  readonly workspace: string;
  /** The audience every connection of this host names. */
  readonly deployment: string;
  readonly state: EligibilityStateStore;
  /** The host's current record of one connection, or `undefined` when it holds none. */
  readonly connection: (connectionId: string) => Promise<HostConnectionRecord | undefined>;
  /** The grants the principal holds on the installation now. */
  readonly grants: () => Promise<readonly string[]>;
  /** The narrowings the principal and the installation apply now. */
  readonly restrictions?: () => Promise<{
    readonly principal: ProviderRestriction;
    readonly installation: ProviderRestriction;
  }>;
  /** Reads the credential a connection's `reference` names. Runs only after every judgement passes. */
  readonly readCredential: CredentialReader;
  /**
   * The failure codes that spend a selection. Every failure does where this is absent. Name them
   * where a later call may run after an ordinary failure, such as `['reauthorize']`. A failure of
   * a named code spends only while the selection its call was admitted under is still the one held.
   */
  readonly spendingFailures?: readonly ProviderFailureCode[];
  /**
   * Whether a failure of a replaced selection spends nothing, as it does where codes are named: a
   * failure of a replaced credential says nothing about its replacement.
   */
  readonly ignoreReplaced?: boolean;
  /**
   * A second record that only rejections reach, named by `scope` within the workspace: a
   * `reauthorize` failure spends it as well as the workspace's own. A policy is judged by the
   * workspace's own unless `judged` names this one, so two policies can share a credential while
   * only a rejection stops the second.
   */
  readonly rejections?: { readonly scope: string; readonly judged?: boolean };
};

/** What a caller says about itself. Admission denies a claim the host does not confirm. */
type HostClaims = {
  readonly environment?: ExecutionEnvironment;
  readonly workload?: WorkloadKind;
  readonly mode?: ModelConnection['auth'];
  readonly billing?: ModelConnection['billing'];
};

type HostDecision =
  | { readonly eligible: true; readonly record: AdmissionRecord }
  | {
      readonly eligible: false;
      readonly explanation: SafeExplanation;
      readonly reason: AdmissionReason | 'deployment';
      readonly record?: AdmissionRecord;
    };

/** A call refused before it ran. */
type HostRefusal = {
  readonly ok: false;
  readonly explanation: SafeExplanation;
  readonly reason: AdmissionReason | 'deployment';
  /** The error the credential reader threw, when a denial was `credential-unavailable`. */
  readonly credentialError?: unknown;
};

/** The adapter. See the module comment. */
export type HostEligibility = {
  /** Whether the host can offer a person the sign-in of `connectionId` here (no selection yet). */
  canConnect(connectionId: string): Promise<boolean>;
  /** The decision for status and catalog: the same judgement as {@link bind}'s, reading no credential. */
  decide(connectionId: string, workload: HostWorkload, claims?: HostClaims): Promise<HostDecision>;
  /** Judge, read the credential and hand back its handle. Records nothing on a later failure. */
  admit(
    connectionId: string,
    workload: HostWorkload,
    claims?: HostClaims,
  ): Promise<{ readonly ok: true; readonly handle: ModelConnectionHandle } | HostRefusal>;
  /**
   * The admission one call of the connection is dispatched through, with the descriptor and the
   * request it is judged under. It is for one call: the descriptor is the one the host holds now,
   * and every admission of it reads the host's state again. A provider entry that admits each of
   * its own requests (`operative-openai/connection`) takes these three.
   */
  bind(
    connectionId: string,
    workload: HostWorkload,
    /**
     * Whether the member this call runs for may use the connection (COR-3235). Read with the
     * host's authority before any credential and again after the last await before each send.
     * Absent where the home has one person.
     */
    permit?: () => Promise<boolean>,
  ): Promise<
    | {
        readonly ok: true;
        /** Whether a request was refused because the member may not use the connection. */
        readonly notPermitted: () => boolean;
        readonly admission: ProviderAdmission;
        readonly connection: ModelConnection;
        readonly request: AdmissionRequest;
        /** What the credential read threw during this call, for the caller's typed handling. */
        readonly credentialError: () => unknown;
        /** Why a request of this call was refused, unsent, for a cause that passes. */
        readonly passing: () => Passing | undefined;
      }
    | HostRefusal
  >;
  /** Records the person's explicit selection of the connection as it is now, numbered by the host. */
  select(connectionId: string): Promise<BillingSelection>;
};

const STATE_WRITE_ATTEMPTS = 5;

/** What one call's admissions saw, in this process only: never part of a record. */
type CallState = {
  /** What the credential read threw. */
  error: unknown;
  /** Whether the host could not read its own state. */
  unread: boolean;
  /** Why a request was refused before it was sent. */
  refused: AdmissionReason | undefined;
  /** Whether the member of this call was refused: the connection's selection is not theirs to spend. */
  notPermitted: boolean;
};

/** A passing cause: something could not be read, or the credential changed under the call. */
type Passing = 'unread' | 'changed';

const newCall = (): CallState => ({
  error: undefined,
  unread: false,
  refused: undefined,
  notPermitted: false,
});

/** Asks `permit`; a member the host cannot check is refused. */
async function permitted(permit: () => Promise<boolean>, call: CallState): Promise<boolean> {
  let allowed = false;
  try {
    allowed = await permit();
  } catch {
    // Refused below.
  }
  if (!allowed) call.notPermitted = true;
  return allowed;
}

/** The refusals that mean a sign-in or a sign-out landed between the admission and the send. */
const CHANGED_UNDER_THE_CALL: ReadonlySet<string> = new Set([
  'stale-revision',
  'account-changed',
  'selection-mismatch',
]);

/**
 * Whether a request was refused before it was sent for a cause that passes: state or a credential
 * that could not be read, or a credential that changed under the call. Nothing was billed and the
 * next admission judges again, so the selection is not spent. A lost sign-in, a removed grant and a
 * spent selection are not passing.
 */
function passingCause(call: CallState): Passing | undefined {
  if (call.refused === undefined) return undefined;
  if (CHANGED_UNDER_THE_CALL.has(call.refused)) return 'changed';
  const unread =
    call.refused === 'authority-unavailable'
      ? call.unread
      : call.error instanceof ChatgptSignInError && call.error.retryable;
  return unread ? 'unread' : undefined;
}

/** The class of cause an admission reason belongs to. */
export function explain(reason: string): SafeExplanation {
  switch (reason) {
    case 'deployment':
    case 'deployment-not-supported':
    case 'environment-mismatch':
      return 'deployment';
    case 'missing-selection':
    case 'selection-mismatch':
    case 'selection-blocked':
    case 'account-changed':
    case 'stale-revision':
      return 'selection';
    case 'missing-grant':
    case 'invalid-scope':
    case 'restriction-widened':
    case 'restricted-by-principal':
    case 'restricted-by-installation':
    case 'not-a-member':
    case 'not-granted':
      return 'permission';
    case 'workload-mismatch':
    case 'workload-not-allowed':
      return 'workload';
    case 'billing-not-supported':
    case 'mode-not-supported':
    case 'claim-mismatch':
    case 'connection-mismatch':
      return 'billing';
    case 'missing-evidence':
      return 'unsupported';
    default:
      return 'unavailable';
  }
}

/** Create the adapter over the host's own state. */
export function createHostEligibility(options: HostEligibilityOptions): HostEligibility {
  // Snapshot what the host passed before the first await: every field is read once, here.
  const {
    environment,
    localCredentialStorage,
    principal,
    workspace,
    deployment,
    state,
    connection: connectionOf,
    grants,
    restrictions,
    readCredential,
  } = options;
  const spending =
    options.spendingFailures === undefined ? undefined : new Set(options.spendingFailures);
  const ignoreReplaced = spending !== undefined || options.ignoreReplaced === true;
  const scope = JSON.stringify([principal, workspace]);
  const rejected =
    options.rejections === undefined
      ? undefined
      : JSON.stringify([principal, workspace, options.rejections.scope]);
  const judged = options.rejections?.judged === true && rejected !== undefined ? rejected : scope;

  /**
   * The environment this host confirms for `record`, or `undefined` when it confirms none: the
   * host named no environment, or the connection keeps a local credential the home cannot hold.
   * Every judgement below starts here, so there is one place the static facts deny.
   */
  function confirmedEnvironment(record: HostConnectionRecord): ExecutionEnvironment | undefined {
    if (keepsLocalCredential(record.connection.runtime) && !localCredentialStorage)
      return undefined;
    return environment;
  }

  async function snapshotFor(
    request: AdmissionRequest,
    connectionId: string,
  ): Promise<AdmissionSnapshot | null> {
    const [{ state: current }, record, held, narrowed] = await Promise.all([
      state.read(),
      connectionOf(connectionId),
      grants(),
      restrictions?.() ?? { principal: {}, installation: {} },
    ]);
    const confirmed = record === undefined ? undefined : confirmedEnvironment(record);
    if (record === undefined || confirmed === undefined) return null;
    if (request.principal !== principal || request.workspace !== workspace) return null;
    if (record.accountId === undefined) return null;
    return {
      capability: record.capability,
      environment: confirmed,
      grants: held,
      principalRestriction: narrowed.principal,
      installationRestriction: narrowed.installation,
      selection: current.selections.get(connectionId) ?? null,
      accountId: record.accountId,
      workload: WORKLOAD_KINDS[workloadOfRequest(request)],
      generation: current.generation,
      blockedThroughGeneration: current.blocked.get(judged) ?? 0,
    };
  }

  // The request's `operation` carries the host workload, so the snapshot confirms it from the
  // host's own value and a claim of another workload is a mismatch.
  const operationPrefix = 'model.invoke:';
  function workloadOfRequest(request: AdmissionRequest): HostWorkload {
    const named = request.operation.slice(operationPrefix.length);
    return named === 'harness' || named === 'delegated' || named === 'scheduled' ? named : 'direct';
  }

  /** Raises one value of the record with compare-and-swap, retrying when another write won. */
  async function update(change: (current: EligibilityState) => EligibilityState | null) {
    for (let attempt = 0; attempt < STATE_WRITE_ATTEMPTS; attempt += 1) {
      const { state: current, revision } = await state.read();
      const next = change(current);
      if (next === null) return;
      if (await state.write(next, revision)) return;
    }
    throw new Error('The eligibility record kept changing.');
  }

  function admissionOver(
    reader: CredentialReader,
    call: CallState = newCall(),
    permit?: () => Promise<boolean>,
  ) {
    /** Reads host state, remembering that a read failed: admission only says it was refused. */
    const read = async <Value>(work: () => Promise<Value>): Promise<Value> => {
      try {
        return await work();
      } catch (error) {
        call.unread = true;
        throw error;
      }
    };
    return createProviderAdmission({
      authority: {
        lookup: (request, connectionId) =>
          read(async () => {
            const record = await connectionOf(connectionId);
            if (record === undefined) return null;
            return {
              memberOfWorkspace:
                request.principal === principal &&
                request.workspace === workspace &&
                (permit === undefined || (await permitted(permit, call))),
              grantedOrganizations: [],
              connection: record.connection,
            };
          }),
      },
      admission: {
        lookup: (request, connectionId) => read(() => snapshotFor(request, connectionId)),
      },
      failures: {
        async recordFailure(report) {
          if (spending !== undefined && !spending.has(report.code)) return;
          // A refused member spends nothing: the selection is the owner's.
          if (call.notPermitted || passingCause(call) !== undefined) return;
          // The bound is the host's own generation at the moment it records, read inside the swap.
          await update((current) => {
            const held = [...current.selections.values()];
            if (ignoreReplaced && !held.some((one) => one.selectionId === report.selectionId))
              return null;
            const reached =
              report.code === 'reauthorize' && rejected !== undefined ? [scope, rejected] : [scope];
            const raised = reached.filter(
              (name) => (current.blocked.get(name) ?? 0) < current.generation,
            );
            if (raised.length === 0) return null;
            const blocked = new Map(current.blocked);
            for (const name of raised) blocked.set(name, current.generation);
            return { ...current, blocked };
          });
        },
      },
      readCredential: reader,
    });
  }

  /** A credential reader that reads nothing: visibility judges without a secret in reach. */
  const visibility = admissionOver(async () => 'visibility');
  /** One admission per call, so concurrent calls never share a credential error. */
  function executionFor(call: CallState, permit?: () => Promise<boolean>) {
    return admissionOver(
      async (reference) => {
        try {
          return await readCredential(reference);
        } catch (error) {
          // Held in this process for the caller's own typed handling, never put in a record.
          call.error = error;
          return null;
        }
      },
      call,
      permit,
    );
  }

  /** The request, built from host values and the caller's claims, before any await past the reads. */
  async function requestFor(
    connectionId: string,
    workload: HostWorkload,
    claims: HostClaims | undefined,
  ): Promise<
    | { readonly request: AdmissionRequest; readonly connection: ModelConnection }
    | { readonly denied: 'deployment' | 'missing-evidence' }
  > {
    const claimed = claims === undefined ? {} : { ...claims };
    const [record, { state: current }] = await Promise.all([
      connectionOf(connectionId),
      state.read(),
    ]);
    if (record === undefined) return { denied: 'missing-evidence' };
    const confirmed = confirmedEnvironment(record);
    if (confirmed === undefined) return { denied: 'deployment' };
    const selection = current.selections.get(connectionId);
    return {
      connection: record.connection,
      request: Object.freeze({
        principal,
        workspace,
        operation: `${operationPrefix}${workload}`,
        deployment,
        workload: claimed.workload ?? WORKLOAD_KINDS[workload],
        environment: claimed.environment ?? confirmed,
        mode: claimed.mode ?? record.connection.auth,
        billing: claimed.billing ?? record.connection.billing,
        selectionId: selection?.selectionId ?? '',
      }),
    };
  }

  /** The reason of a refusal and the class of cause it belongs to. */
  function refusal(reason: AdmissionReason | 'deployment'): {
    readonly explanation: SafeExplanation;
    readonly reason: AdmissionReason | 'deployment';
  } {
    return { explanation: explain(reason), reason };
  }

  /** The reason a denied admission names: an admitted or failed record is no denial. */
  function denialReason(record: AdmissionRecord): AdmissionReason {
    const { reason } = record;
    return reason === 'admitted' || reason === 'provider-failure'
      ? 'authority-unavailable'
      : reason;
  }

  const eligibility: HostEligibility = {
    async canConnect(connectionId) {
      const [record, narrowed] = await Promise.all([
        connectionOf(connectionId),
        restrictions?.() ?? { principal: {}, installation: {} },
      ]);
      const confirmed = record === undefined ? undefined : confirmedEnvironment(record);
      if (record === undefined || confirmed === undefined) return false;
      const capability = record.capability;
      if (capability === null || capability.provenance.length === 0) return false;
      const allowed = (restriction: ProviderRestriction): boolean =>
        restriction.deployments === undefined || restriction.deployments.includes(confirmed);
      return (
        capability.deployments.includes(confirmed) &&
        allowed(narrowed.principal) &&
        allowed(narrowed.installation)
      );
    },
    async decide(connectionId, workload, claims) {
      const built = await requestFor(connectionId, workload, claims);
      if ('denied' in built) return { eligible: false, ...refusal(built.denied) };
      const result = await visibility.admit(built.connection, built.request);
      return result.ok
        ? { eligible: true, record: result.record }
        : { eligible: false, ...refusal(denialReason(result.record)), record: result.record };
    },
    async admit(connectionId, workload, claims) {
      const built = await requestFor(connectionId, workload, claims);
      if ('denied' in built) return { ok: false, ...refusal(built.denied) };
      const box = newCall();
      const result = await executionFor(box).admit(built.connection, built.request);
      if (result.ok) return { ok: true, handle: result.handle };
      const reason = denialReason(result.record);
      return {
        ok: false,
        ...refusal(reason),
        ...(reason === 'credential-unavailable' && box.error !== undefined
          ? { credentialError: box.error }
          : {}),
      };
    },
    async bind(connectionId, workload, permit) {
      const built = await requestFor(connectionId, workload, undefined);
      if ('denied' in built) return { ok: false, ...refusal(built.denied) };
      const box = newCall();
      const admission = executionFor(box, permit);
      return {
        ok: true,
        notPermitted: () => box.notPermitted,
        // `admit` is what each request asks: a refusal there sent nothing.
        admission: {
          dispatch: (connection, request, run) => admission.dispatch(connection, request, run),
          async admit(connection, request) {
            const result = await admission.admit(connection, request);
            if (!result.ok) {
              box.refused = denialReason(result.record);
              return result;
            }
            const refuse = (
              reason:
                'not-granted' | 'stale-revision' | 'selection-mismatch' | 'authority-unavailable',
            ) => {
              box.refused = reason;
              return {
                ok: false,
                record: { ...result.record, outcome: 'denied', reason },
              } as const;
            };
            // A grant or a membership can have ended while the admission read the host's other state.
            if (permit !== undefined && !(await permitted(permit, box)))
              return refuse('not-granted');
            // A sign-out or a new sign-in can have landed during any await above, so what was
            // admitted is compared with what is there now, after the last of them: nothing awaits
            // between the comparison and handing the credential over.
            let current: EligibilityState;
            let now: HostConnectionRecord | undefined;
            try {
              ({ state: current } = await state.read());
              now = await connectionOf(connection.id);
            } catch {
              box.unread = true;
              return refuse('authority-unavailable');
            }
            if (now?.connection.revision !== connection.revision) return refuse('stale-revision');
            const selected = current.selections.get(connection.id)?.selectionId;
            if (selected !== request.selectionId) return refuse('selection-mismatch');
            return result;
          },
        },
        connection: built.connection,
        request: built.request,
        credentialError: () => box.error,
        passing: () => passingCause(box),
      };
    },
    async select(connectionId) {
      const record = await connectionOf(connectionId);
      const accountId = record?.accountId;
      if (record === undefined || accountId === undefined) {
        throw new Error('The host holds no account for this connection.');
      }
      let selection: BillingSelection | undefined;
      await update((current) => {
        const generation = current.generation + 1;
        selection = {
          selectionId: `${connectionId}:${generation}`,
          connectionId,
          mode: record.connection.auth,
          billing: record.connection.billing,
          accountId,
          generation,
        };
        const selections = new Map(current.selections);
        selections.set(connectionId, selection);
        return { ...current, generation, selections };
      });
      if (selection === undefined) throw new Error('The selection was not recorded.');
      return selection;
    },
  };
  return eligibility;
}
