import {
  WORKER_CAPABILITIES,
  type WorkerCapability,
  type WorkerSessionRecord,
} from './worker-contract-schemas.ts';
import {
  evaluateWorkerFreshness,
  isWorkerActivityAccepted,
  isWorkerCapabilityGranted,
} from './worker-session-checks.ts';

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

/** Refuses when the condition holds. Every check is a pure read, so evaluating them all is safe. */
function refuseIf(
  condition: boolean,
  outcome: WorkerRefusalOutcome,
  reason: WorkerRefusalReason,
): WorkerRefusal | undefined {
  return condition ? refuse(outcome, reason) : undefined;
}

/** The first refusal in check order, or `undefined` when every check passed. */
function firstRefusal(
  ...refusals: readonly (WorkerRefusal | undefined)[]
): WorkerRefusal | undefined {
  return refusals.find((refusal) => refusal !== undefined);
}

/** Compares by UTF-16 code unit, so the order never depends on a locale. */
function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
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
  return firstRefusal(
    checkVocabulary(request),
    checkGrant(request, snapshot.grant),
    checkConnectionState(request, snapshot.connections),
  );
}

/** Refuses a capability name outside the closed vocabulary instead of ignoring it. */
function checkVocabulary(request: WorkerActivityRequest): WorkerRefusal | undefined {
  const vocabulary: readonly string[] = WORKER_CAPABILITIES;
  return refuseIf(
    request.requiredCapabilities.some((name) => !vocabulary.includes(name)),
    'unavailable',
    'unknown_feature',
  );
}

/** Checks the caller's grant against the exact principal, scope, activity, capabilities, billing and connection. */
function checkGrant(
  request: WorkerActivityRequest,
  grant: WorkerCallerGrant,
): WorkerRefusal | undefined {
  const { connection, billingIntent } = request;
  return firstRefusal(
    refuseIf(grant.revoked, 'revoked', 'grant_revoked'),
    refuseIf(grant.principal !== request.principal, 'revoked', 'grant_principal_mismatch'),
    refuseIf(grant.scope !== request.scope, 'revoked', 'grant_scope_mismatch'),
    refuseIf(!grant.activities.includes(request.activity), 'revoked', 'grant_activity_missing'),
    refuseIf(
      request.requiredCapabilities.some((name) => !grant.capabilities.some((c) => c === name)),
      'revoked',
      'grant_capability_missing',
    ),
    refuseIf(
      billingIntent !== undefined && !grant.billingIntents.includes(billingIntent),
      'revoked',
      'grant_billing_missing',
    ),
    refuseIf(
      connection !== undefined &&
        !grant.connections.some((reference) => sameReference(reference, connection.reference)),
      'revoked',
      'grant_connection_missing',
    ),
  );
}

/** Checks the one connection the request names: known, not revoked, at the authorized revision, online, not exhausted. */
function checkConnectionState(
  request: WorkerActivityRequest,
  connections: readonly WorkerConnectionState[],
): WorkerRefusal | undefined {
  const { connection } = request;
  if (connection === undefined) return undefined;
  const state = connections.find((entry) => sameReference(entry.reference, connection.reference));
  return firstRefusal(
    refuseIf(state === undefined, 'unavailable', 'connection_unknown'),
    refuseIf(state?.status === 'revoked', 'revoked', 'connection_revoked'),
    refuseIf(state?.revision !== connection.revision, 'changed', 'connection_revision_changed'),
    refuseIf(state?.status === 'offline', 'offline', 'connection_offline'),
    refuseIf(state?.status === 'exhausted', 'capacity-limited', 'connection_exhausted'),
  );
}

/** Checks that the record is the scope, installation and generation the request pinned. */
function checkIdentity(
  request: WorkerActivityRequest,
  record: WorkerSessionRecord,
): WorkerRefusal | undefined {
  return firstRefusal(
    refuseIf(record.scope !== request.scope, 'changed', 'scope_changed'),
    refuseIf(record.installationId !== request.installationId, 'changed', 'installation_changed'),
    refuseIf(record.generation !== request.expectedGeneration, 'changed', 'generation_changed'),
  );
}

/** Checks that the Worker is active, heard from within one freshness window, and permitted locally. */
function checkLiveness(candidate: WorkerCandidate, now: number): WorkerRefusal | undefined {
  const { record } = candidate;
  return firstRefusal(
    refuseIf(
      record.lifecycle === 'superseded' || record.lifecycle === 'removed',
      'unavailable',
      'worker_not_active',
    ),
    refuseIf(record.lifecycle === 'draining', 'unavailable', 'worker_draining'),
    refuseIf(evaluateWorkerFreshness(record, now) !== 'fresh', 'offline', 'heartbeat_stale'),
    refuseIf(candidate.localPermission !== 'enabled', 'revoked', 'local_permission_disabled'),
  );
}

/** Reports whether every required capability is both declared by the Worker and granted by the server. */
function hasEveryCapability(request: WorkerActivityRequest, record: WorkerSessionRecord): boolean {
  const declared: readonly string[] = record.claims.capabilities;
  return request.requiredCapabilities.every(
    (name) =>
      declared.includes(name) && isWorkerCapabilityGranted(record.grants, name as WorkerCapability),
  );
}

/** Checks the execution requirements against the server's accepted values: activity, runtime, capabilities, connection and capacity. */
function checkRequirements(
  request: WorkerActivityRequest,
  candidate: WorkerCandidate,
): WorkerRefusal | undefined {
  const { record } = candidate;
  const { connection, runtimes } = request;
  return firstRefusal(
    refuseIf(
      !isWorkerActivityAccepted(record, request.activity),
      'unavailable',
      'activity_not_accepted',
    ),
    refuseIf(
      runtimes !== undefined && !runtimes.includes(record.claims.runtime.name),
      'unavailable',
      'runtime_unsupported',
    ),
    refuseIf(!hasEveryCapability(request, record), 'unavailable', 'capability_unavailable'),
    refuseIf(
      connection !== undefined &&
        !record.accepted.verifiedConnections.some((reference) =>
          sameReference(reference, connection.reference),
        ),
      'unavailable',
      'connection_not_verified',
    ),
    // Asks whether a slot is free, so a count that is not a number refuses.
    refuseIf(
      !(candidate.inFlight < record.accepted.concurrency),
      'capacity-limited',
      'no_capacity',
    ),
  );
}

/** Checks one Worker against the request. The first failing check is the reason. */
function checkCandidate(
  request: WorkerActivityRequest,
  candidate: WorkerCandidate,
  now: number,
): WorkerRefusal | undefined {
  return firstRefusal(
    checkIdentity(request, candidate.record),
    checkLiveness(candidate, now),
    checkRequirements(request, candidate),
  );
}

/**
 * The order in which an outcome is reported. `changed` is last because it can only be reported when
 * no candidate is the pinned registration, so it never competes with another outcome.
 */
const REFUSAL_PRECEDENCE: readonly WorkerRefusalOutcome[] = [
  'revoked',
  'unavailable',
  'capacity-limited',
  'offline',
  'changed',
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
 * the candidates (revoked, unavailable, capacity-limited, offline, then changed). `changed` is last,
 * so a record from another scope, installation or generation never masks the pinned one.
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
      compareText(left.record.workerId, right.record.workerId) ||
      compareText(left.record.registrationId, right.record.registrationId),
  );
  if (best !== undefined) {
    return { ok: true, operationId, selected: identityOf(best.record), decisions };
  }
  for (const outcome of REFUSAL_PRECEDENCE) {
    // The lowest reason of the winning outcome, so input order never changes the answer.
    const [reason] = refusals
      .filter((refusal) => refusal.outcome === outcome)
      .map((refusal) => refusal.reason)
      .toSorted(compareText);
    if (reason !== undefined) return { ok: false, operationId, decisions, outcome, reason };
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
