import {
  WORKER_CAPABILITIES,
  type WorkerCapability,
  type WorkerHeartbeat,
  type WorkerRegistrationRequest,
  type WorkerSessionRecord,
} from './worker-contract-schemas.ts';
import {
  evaluateWorkerFreshness,
  isWorkerActivityAccepted,
  isWorkerCapabilityGranted,
} from './worker-contracts.ts';

/**
 * Transport-independent Activity eligibility for version 1 of the Worker contract: the in-process
 * types an engine adapter and a control plane share, and one pure selector that intersects the
 * caller's grant, the current registration, local permission, an eligible connection and the
 * execution requirements. It reads no clock, store or network, performs no retry and owns no queue.
 *
 * Nothing here is a wire shape, so none of it is parsed. A control plane builds a
 * {@link WorkerEligibilitySnapshot} from records it already holds (`WorkerSessionRecord` values that
 * went through `parseWorkerSessionRecord`) and reads it again, fresh, immediately before dispatch.
 *
 * @module worker-eligibility
 */

/** An opaque `{ scope, id }` reference to a model or harness connection. It carries no address or credential. */
export type WorkerConnectionReference = Readonly<{ scope: string; id: string }>;

/**
 * An authorized Activity request. Engine attempt details (an engine's activity or attempt number)
 * are never part of it: they travel in {@link WorkerActivityAttempt}, so a retry is the same request.
 */
export type WorkerActivityRequest = Readonly<{
  /** The logical operation, stable across engine attempts and retries. */
  operationId: string;
  /** The exact principal the work runs for. */
  principal: string;
  /** The exact deployment scope the work runs in. */
  scope: string;
  /** The installation whose live registration must run the work. */
  installationId: string;
  /** The installation generation the caller expects; a replaced registration no longer matches. */
  expectedGeneration: number;
  /** The Activity name. */
  activity: string;
  /**
   * Capability names the work needs. Names outside the closed `WORKER_CAPABILITIES` vocabulary are
   * refused as `unknown_feature` rather than ignored, so a typo never silently drops a requirement.
   */
  requiredCapabilities: readonly string[];
  /**
   * Runtime names that can run the work. Omitted means any runtime; an empty list matches none. The
   * runtime a Worker reports is a hint about execution, never an authorization.
   */
  runtimes?: readonly string[];
  /** The opaque connection the work must use and the revision the caller authorized. */
  connection?: Readonly<{ reference: WorkerConnectionReference; revision: number }>;
  /** Opaque billing intent. The grant must list it; it is never substituted. */
  billingIntent?: string;
}>;

/** Engine attempt details, kept apart from the logical request. */
export type WorkerActivityAttempt = Readonly<{
  engineActivityId: string;
  attemptNumber: number;
}>;

/** What the caller is currently allowed to do. */
export type WorkerCallerGrant = Readonly<{
  principal: string;
  scope: string;
  /** True once the caller's authority was withdrawn; the other fields then no longer matter. */
  revoked: boolean;
  activities: readonly string[];
  capabilities: readonly WorkerCapability[];
  connections: readonly WorkerConnectionReference[];
  billingIntents: readonly string[];
}>;

/** The control plane's current view of one connection. */
export type WorkerConnectionState = Readonly<{
  reference: WorkerConnectionReference;
  revision: number;
  status: 'available' | 'offline' | 'exhausted' | 'revoked';
}>;

/** One registered Worker plus the two facts the control plane owns outside the record. */
export type WorkerCandidate = Readonly<{
  /** The server's record. A selector reads `accepted`, `grants` and `lastSeenAt`, never `claims` for authority. */
  record: WorkerSessionRecord;
  /** The Worker host's local permission to run work for the installation. */
  localPermission: 'enabled' | 'disabled';
  /** Activities the control plane has dispatched to this Worker and not yet seen finish. */
  inFlight: number;
}>;

/** Everything the selector reads. It is a value, so a caller can build a fresh one before each use. */
export type WorkerEligibilitySnapshot = Readonly<{
  grant: WorkerCallerGrant;
  connections: readonly WorkerConnectionState[];
  candidates: readonly WorkerCandidate[];
  /** The control plane's clock in epoch milliseconds. */
  now: number;
}>;

/** The five separate ways a request is refused. */
export type WorkerRefusalOutcome =
  'offline' | 'unavailable' | 'changed' | 'capacity-limited' | 'revoked';

/** Stable, secret-free reasons. Each is a fixed literal: no input value is ever interpolated. */
export type WorkerRefusalReason =
  | 'unknown_feature'
  | 'grant_revoked'
  | 'grant_principal_mismatch'
  | 'grant_scope_mismatch'
  | 'grant_activity_missing'
  | 'grant_capability_missing'
  | 'grant_connection_missing'
  | 'grant_billing_missing'
  | 'connection_unknown'
  | 'connection_revoked'
  | 'connection_revision_changed'
  | 'connection_offline'
  | 'connection_exhausted'
  | 'scope_changed'
  | 'installation_changed'
  | 'generation_changed'
  | 'registration_missing'
  | 'worker_not_active'
  | 'worker_draining'
  | 'heartbeat_stale'
  | 'local_permission_disabled'
  | 'activity_not_accepted'
  | 'runtime_unsupported'
  | 'capability_unavailable'
  | 'connection_not_verified'
  | 'no_capacity'
  | 'no_candidates';

/** A refusal: the category and the stable reason. */
export type WorkerRefusal = Readonly<{
  outcome: WorkerRefusalOutcome;
  reason: WorkerRefusalReason;
}>;

/** The identity of one registration, enough to tell whether it is still the one that was selected. */
export type WorkerCandidateIdentity = Readonly<{
  workerId: string;
  registrationId: string;
  generation: number;
}>;

/** One candidate's verdict. */
export type WorkerCandidateDecision = Readonly<
  { identity: WorkerCandidateIdentity } & (
    { eligible: true } | ({ eligible: false } & WorkerRefusal)
  )
>;

/** The result of selecting among candidates. `decisions` lists every candidate considered. */
export type WorkerSelection =
  | Readonly<{
      ok: true;
      operationId: string;
      selected: WorkerCandidateIdentity;
      decisions: readonly WorkerCandidateDecision[];
    }>
  | Readonly<
      {
        ok: false;
        operationId: string;
        decisions: readonly WorkerCandidateDecision[];
      } & WorkerRefusal
    >;

/** The answer a `currentAuthority` callback gives: still allowed, or why not. */
export type WorkerAuthorityCheck = Readonly<{ ok: true }> | Readonly<{ ok: false } & WorkerRefusal>;

function sameReference(left: WorkerConnectionReference, right: WorkerConnectionReference): boolean {
  return left.scope === right.scope && left.id === right.id;
}

function refuse(outcome: WorkerRefusalOutcome, reason: WorkerRefusalReason): WorkerRefusal {
  return { outcome, reason };
}

function identityOf(record: WorkerSessionRecord): WorkerCandidateIdentity {
  return {
    workerId: record.workerId,
    registrationId: record.registrationId,
    generation: record.generation,
  };
}

/**
 * Checks everything that does not depend on a Worker: the request's vocabulary, the caller's grant
 * and the state of the one connection the request names. The first failure wins, and a failure here
 * refuses every candidate, so no other connection, payer or location is ever tried in its place.
 */
function checkRequest(
  request: WorkerActivityRequest,
  snapshot: WorkerEligibilitySnapshot,
): WorkerRefusal | undefined {
  const { grant } = snapshot;
  const vocabulary: readonly string[] = WORKER_CAPABILITIES;
  if (request.requiredCapabilities.some((name) => !vocabulary.includes(name))) {
    return refuse('unavailable', 'unknown_feature');
  }
  if (grant.revoked) return refuse('revoked', 'grant_revoked');
  if (grant.principal !== request.principal) return refuse('revoked', 'grant_principal_mismatch');
  if (grant.scope !== request.scope) return refuse('revoked', 'grant_scope_mismatch');
  if (!grant.activities.includes(request.activity)) {
    return refuse('revoked', 'grant_activity_missing');
  }
  if (request.requiredCapabilities.some((name) => !grant.capabilities.some((c) => c === name))) {
    return refuse('revoked', 'grant_capability_missing');
  }
  if (
    request.billingIntent !== undefined &&
    !grant.billingIntents.includes(request.billingIntent)
  ) {
    return refuse('revoked', 'grant_billing_missing');
  }
  const { connection } = request;
  if (connection === undefined) return undefined;
  if (!grant.connections.some((reference) => sameReference(reference, connection.reference))) {
    return refuse('revoked', 'grant_connection_missing');
  }
  const state = snapshot.connections.find((entry) =>
    sameReference(entry.reference, connection.reference),
  );
  if (state === undefined) return refuse('unavailable', 'connection_unknown');
  if (state.status === 'revoked') return refuse('revoked', 'connection_revoked');
  if (state.revision !== connection.revision) {
    return refuse('changed', 'connection_revision_changed');
  }
  if (state.status === 'offline') return refuse('offline', 'connection_offline');
  if (state.status === 'exhausted') return refuse('capacity-limited', 'connection_exhausted');
  return undefined;
}

/** Checks one Worker against the request. The first failing check is the reason. */
function checkCandidate(
  request: WorkerActivityRequest,
  candidate: WorkerCandidate,
  now: number,
): WorkerRefusal | undefined {
  const { record } = candidate;
  if (record.scope !== request.scope) return refuse('changed', 'scope_changed');
  if (record.installationId !== request.installationId) {
    return refuse('changed', 'installation_changed');
  }
  if (record.generation !== request.expectedGeneration) {
    return refuse('changed', 'generation_changed');
  }
  if (record.lifecycle === 'superseded' || record.lifecycle === 'removed') {
    return refuse('unavailable', 'worker_not_active');
  }
  if (record.lifecycle === 'draining') return refuse('unavailable', 'worker_draining');
  if (evaluateWorkerFreshness(record, now) !== 'fresh') return refuse('offline', 'heartbeat_stale');
  if (candidate.localPermission !== 'enabled') {
    return refuse('revoked', 'local_permission_disabled');
  }
  if (!isWorkerActivityAccepted(record, request.activity)) {
    return refuse('unavailable', 'activity_not_accepted');
  }
  if (request.runtimes !== undefined && !request.runtimes.includes(record.claims.runtime.name)) {
    return refuse('unavailable', 'runtime_unsupported');
  }
  const declared: readonly string[] = record.claims.capabilities;
  const capabilityMissing = request.requiredCapabilities.some(
    (name) =>
      !declared.includes(name) ||
      !isWorkerCapabilityGranted(record.grants, name as WorkerCapability),
  );
  if (capabilityMissing) return refuse('unavailable', 'capability_unavailable');
  const { connection } = request;
  if (
    connection !== undefined &&
    !record.accepted.verifiedConnections.some((reference) =>
      sameReference(reference, connection.reference),
    )
  ) {
    return refuse('unavailable', 'connection_not_verified');
  }
  if (candidate.inFlight >= record.accepted.concurrency) {
    return refuse('capacity-limited', 'no_capacity');
  }
  return undefined;
}

const REFUSAL_PRECEDENCE: readonly WorkerRefusalOutcome[] = [
  'revoked',
  'changed',
  'unavailable',
  'capacity-limited',
  'offline',
];

/** Free slots under the server's accepted concurrency. */
function freeCapacity(candidate: WorkerCandidate): number {
  return candidate.record.accepted.concurrency - candidate.inFlight;
}

/**
 * Selects the one Worker that may run the request, or refuses with the reason. Only a Worker that is
 * current, authorized and matching qualifies; among those the one with the most free capacity wins,
 * then the lowest `workerId` and `registrationId`, so the result never depends on input order.
 *
 * Authority comes from the snapshot: the caller's grant, the server's `accepted` values and the
 * connection's current state. A Worker's own claims, its queue name and any discovery response
 * confer none, and the engine kind is never read, so equivalent Weft and Temporal descriptors give
 * the same decision. When nothing qualifies, the refusal is the highest-precedence outcome among
 * the candidates (revoked, changed, unavailable, capacity-limited, offline).
 */
export function selectWorkerCandidate(
  request: WorkerActivityRequest,
  snapshot: WorkerEligibilitySnapshot,
): WorkerSelection {
  const { operationId } = request;
  const requestRefusal = checkRequest(request, snapshot);
  if (requestRefusal !== undefined) {
    const decisions = snapshot.candidates.map((candidate): WorkerCandidateDecision => ({
      identity: identityOf(candidate.record),
      eligible: false,
      ...requestRefusal,
    }));
    return { ok: false, operationId, decisions, ...requestRefusal };
  }
  const decisions: WorkerCandidateDecision[] = [];
  const qualified: WorkerCandidate[] = [];
  const refusals: WorkerRefusal[] = [];
  for (const candidate of snapshot.candidates) {
    const refusal = checkCandidate(request, candidate, snapshot.now);
    const identity = identityOf(candidate.record);
    if (refusal === undefined) {
      qualified.push(candidate);
      decisions.push({ identity, eligible: true });
    } else {
      refusals.push(refusal);
      decisions.push({ identity, eligible: false, ...refusal });
    }
  }
  const [best] = qualified.toSorted(
    (left, right) =>
      freeCapacity(right) - freeCapacity(left) ||
      left.record.workerId.localeCompare(right.record.workerId) ||
      left.record.registrationId.localeCompare(right.record.registrationId),
  );
  if (best !== undefined) {
    return { ok: true, operationId, selected: identityOf(best.record), decisions };
  }
  for (const outcome of REFUSAL_PRECEDENCE) {
    const found = refusals.find((refusal) => refusal.outcome === outcome);
    if (found !== undefined) return { ok: false, operationId, decisions, ...found };
  }
  return { ok: false, operationId, decisions, ...refuse('unavailable', 'no_candidates') };
}

/**
 * Re-checks one already selected registration against a fresh snapshot. It passes only when the
 * same registration and generation is still present and still eligible: a revoked grant, a changed
 * connection revision, a replaced registration or a stale heartbeat each refuse it, with the same
 * reasons the selector uses. A Worker that now qualifies but is a different registration is not
 * the one that was authorized.
 */
export function recheckWorkerCandidate(
  request: WorkerActivityRequest,
  selected: WorkerCandidateIdentity,
  snapshot: WorkerEligibilitySnapshot,
): WorkerAuthorityCheck {
  const requestRefusal = checkRequest(request, snapshot);
  if (requestRefusal !== undefined) return { ok: false, ...requestRefusal };
  const candidate = snapshot.candidates.find(
    ({ record }) =>
      record.registrationId === selected.registrationId &&
      record.generation === selected.generation &&
      record.workerId === selected.workerId,
  );
  if (candidate === undefined) return { ok: false, ...refuse('changed', 'registration_missing') };
  const refusal = checkCandidate(request, candidate, snapshot.now);
  return refusal === undefined ? { ok: true } : { ok: false, ...refusal };
}

/** What an engine adapter receives with every callback. */
export type WorkerAdapterContext = Readonly<{
  /** Aborts when the work is cancelled, the Worker drains or the host shuts down. */
  signal: AbortSignal;
  /** Re-reads current authority on demand. An adapter calls it before any step that spends authority. */
  currentAuthority: () => WorkerAuthorityCheck;
}>;

/** An adapter's answer to an admission question. */
export type WorkerAdmission =
  Readonly<{ admitted: true }> | Readonly<{ admitted: false } & WorkerRefusal>;

/**
 * The minimal surface an engine (Weft or a Temporal Activity host) implements. There is no
 * operation that downloads code, runs a shell command or reads a file: an adapter only starts,
 * advertises, admits, reports liveness, cancels and drains the Activities it already hosts.
 */
export interface WorkerEngineAdapter {
  /** Starts one engine attempt of an authorized request. Called only after authority was re-read. */
  start(
    request: WorkerActivityRequest,
    attempt: WorkerActivityAttempt,
    context: WorkerAdapterContext,
  ): Promise<void>;
  /** Describes the Worker for registration, as a claim the control plane verifies or clamps. */
  advertise(context: WorkerAdapterContext): Promise<WorkerRegistrationRequest>;
  /** Decides whether the host itself will take the request now. */
  admit(request: WorkerActivityRequest, context: WorkerAdapterContext): Promise<WorkerAdmission>;
  /** Produces the next liveness report for the given registration. */
  heartbeat(
    registrationId: string,
    generation: number,
    context: WorkerAdapterContext,
  ): Promise<WorkerHeartbeat>;
  /** Cancels the logical operation's in-flight attempt. */
  cancel(operationId: string, context: WorkerAdapterContext): Promise<void>;
  /** Stops taking new work and lets in-flight work finish. */
  drain(context: WorkerAdapterContext): Promise<void>;
}

/** The result of an attempt to dispatch. A refusal means the adapter was not called. */
export type WorkerDispatchResult =
  Readonly<{ dispatched: true }> | Readonly<{ dispatched: false } & WorkerRefusal>;

/**
 * Dispatches a selected Activity to an adapter. Authority is read fresh, here, after the selection
 * and immediately before `start`: a candidate whose grant was revoked, whose connection changed or
 * whose registration was replaced since the selection is refused and the adapter is never invoked.
 * There is no retry and no fallback to another candidate; a caller selects again if it wants one.
 */
export async function dispatchWorkerActivity(
  input: Readonly<{
    adapter: WorkerEngineAdapter;
    request: WorkerActivityRequest;
    attempt: WorkerActivityAttempt;
    selected: WorkerCandidateIdentity;
    readSnapshot: () => WorkerEligibilitySnapshot;
    signal: AbortSignal;
  }>,
): Promise<WorkerDispatchResult> {
  const { adapter, request, attempt, selected, readSnapshot, signal } = input;
  const currentAuthority = (): WorkerAuthorityCheck =>
    recheckWorkerCandidate(request, selected, readSnapshot());
  const check = currentAuthority();
  if (!check.ok) return { dispatched: false, outcome: check.outcome, reason: check.reason };
  await adapter.start(request, attempt, { signal, currentAuthority });
  return { dispatched: true };
}
