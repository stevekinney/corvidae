import { sha256HexSync } from '@lostgradient/cryptography';
import {
  ApprovalBindingError,
  validateApprovalBinding,
  type ApprovalBindingPayload,
  type ApprovalStateStore,
} from 'armorer';
import { z } from 'zod';

import type {
  MediatedBudget,
  MediatedReservationReceipt,
  MediatedReservationRequest,
} from './mediated-budget';

const identifier = z.string().min(1);
const approvalContext = z.strictObject({
  principalId: identifier,
  tenantId: identifier,
  ownerId: identifier,
  authorizationRevision: identifier,
  capabilitiesRevision: identifier,
  audience: z.enum(['public', 'tenant', 'operator']),
  agentId: identifier,
  runId: identifier,
  toolboxRevision: identifier,
  toolDefinitionRevision: identifier,
  policyRevision: identifier,
  approvalRevision: identifier,
});
const routing = z.strictObject({
  version: z.literal(1),
  connectionId: identifier,
  connectionRevision: z.int().nonnegative(),
  fundingSource: identifier,
  billingRoute: identifier,
  actorId: identifier,
  connectionOwnerId: identifier,
  authorizationScope: identifier,
  permissionRevision: identifier,
  executionAuthority: identifier,
});
const action = z.strictObject({
  operationId: identifier,
  target: identifier,
  actionVersion: identifier,
  parameters: z.string(),
  provider: identifier,
  model: identifier,
  approvalId: identifier,
  context: approvalContext,
  routing: routing.optional(),
});

/**
 * The connection routing an exact action is approved for. Every field is an opaque identifier the
 * host assigns and maps from its own records. For example, a host may take `connectionId` and
 * `connectionRevision` from a resolved `@lostgradient/model-connections` connection's `id` and
 * `revision`; the funding, billing, scope, permission and authority fields have no counterpart there
 * and are the host's own. This package takes no dependency on that package or on a provider SDK.
 * The record holds no credential, token or prompt.
 */
export type MediatedRouting = z.infer<typeof routing>;

/** A protected action with the operation owner's versioned serialization of its exact parameters. */
export type MediatedAction = z.infer<typeof action>;

const targetTag = 'operative.mediated-target';
const targetFields = [
  'connectionId',
  'connectionRevision',
  'fundingSource',
  'billingRoute',
  'actorId',
  'connectionOwnerId',
  'authorizationScope',
  'permissionRevision',
  'executionAuthority',
] as const;

/**
 * Describe the protected target of a routed action as versioned text: a JSON array that starts with
 * a tag and the format version and then holds the nine opaque fields in a fixed order. A JSON array
 * of separately quoted strings cannot be made to collide by moving text between fields. This text is
 * digested into the approval and the reservation's stored action digest, so changing it is a one-way door.
 */
export function describeProtectedTarget(input: MediatedRouting): string {
  const parsed = routing.parse(structuredClone(input));
  return JSON.stringify([targetTag, parsed.version, ...targetFields.map((key) => parsed[key])]);
}

/** Read a description back. Anything but the exact canonical text of a valid routing throws. */
export function parseProtectedTarget(text: string): MediatedRouting {
  let decoded: unknown;
  try {
    decoded = JSON.parse(text);
  } catch {
    throw new TypeError('The protected target description is not valid JSON.');
  }
  if (
    !Array.isArray(decoded) ||
    decoded.length !== targetFields.length + 2 ||
    decoded[0] !== targetTag
  ) {
    throw new TypeError('The protected target description has an unknown shape.');
  }
  const [, version, ...values] = decoded as unknown[];
  const candidate = routing.safeParse({
    version,
    ...Object.fromEntries(targetFields.map((key, index) => [key, values[index]])),
  });
  if (!candidate.success || describeProtectedTarget(candidate.data) !== text) {
    throw new TypeError('The protected target description is not canonical.');
  }
  return candidate.data;
}

/** A current approval returned by the authenticated operation owner. */
export type MediatedApproval = {
  /** Identifier of the current approval. */
  approvalId: string;
  /** Digest of the authorized action. */
  actionDigest: string;
  /** Binding issued with the approval. */
  binding: ApprovalBindingPayload;
};

/**
 * Bind the exact operation, target, action version, parameters and approval context. An action
 * without routing keeps its version 1 digest. A routed action digests version 2: every other field
 * and the versioned description of the protected target, so no routing change inherits an approval.
 */
export function digestMediatedAction(input: MediatedAction): string {
  const { routing: protectedRouting, ...rest } = action.parse(structuredClone(input));
  if (protectedRouting === undefined) return sha256HexSync(JSON.stringify([1, rest]));
  return sha256HexSync(JSON.stringify([2, rest, describeProtectedTarget(protectedRouting)]));
}

/** Mediated dispatch depends on a current approval lookup and an atomic capacity reservation. */
export type MediatedOperationOptions<Result> = {
  /** Budget used to reserve capacity before dispatch. */
  budget: MediatedBudget;
  /** Current time used to judge admission. */
  now: () => number;
  /** Read the decision from the authenticated operation owner. Caller-supplied approval data is not a decision. */
  resolveApproval: (action: MediatedAction) => Promise<MediatedApproval | null>;
  /** Consume the exact approval in the owner's authority, ordered against revocation and revision invalidation. */
  approvalState: Pick<ApprovalStateStore, 'consume'>;
  /**
   * Read the host's current routing for a routed action: the connection and revision, funding
   * source, actor, owner, scope, permission revision and execution authority as the host holds them
   * now, or `null` when the host withdrew access. It is read again before every step that spends the
   * approval or the provider, never cached. A routed action without this option is refused.
   */
  resolveRouting?: (action: MediatedAction) => Promise<MediatedRouting | null>;
  /** Execute the exact authorized action only after admission. Honor the signal and persist transport evidence for reconciliation. */
  dispatch: (
    action: MediatedAction,
    reservation: MediatedReservationReceipt,
    signal?: AbortSignal,
  ) => Promise<Result>;
};

type MediatedDispatchResult<Result> =
  | { outcome: 'dispatched'; result: Result; receipt: MediatedReservationReceipt }
  | { outcome: 'replayed'; receipt: MediatedReservationReceipt }
  | {
      outcome: 'held';
      reason: 'approval' | 'authority' | 'canceled' | 'reservation';
      receipt: MediatedReservationReceipt;
    }
  | {
      outcome: 'refused';
      reason: 'approval' | 'authority' | 'capacity' | 'override' | 'canceled';
    };

/** Wrap the actual operation entry point. Each committed reservation can dispatch at most once through this wrapper. */
export function createMediatedOperation<Result>(options: MediatedOperationOptions<Result>) {
  const { budget, now, resolveApproval, approvalState, dispatch, resolveRouting } = options;

  /** A legacy action has no routing to hold. A routed one needs the host's current, identical routing. */
  async function routingIsCurrent(proposed: MediatedAction): Promise<boolean> {
    if (proposed.routing === undefined) return true;
    if (resolveRouting === undefined) return false;
    const current = await resolveRouting(action.parse(proposed));
    if (current === null) return false;
    if (!routing.safeParse(current).success) return false;
    return describeProtectedTarget(current) === describeProtectedTarget(proposed.routing);
  }

  async function currentApproval(
    proposed: MediatedAction,
    digest: string,
  ): Promise<ApprovalBindingPayload | null> {
    const approval = await resolveApproval(action.parse(proposed));
    if (
      !approval ||
      approval.approvalId !== proposed.approvalId ||
      approval.actionDigest !== digest
    )
      return null;
    try {
      const binding = structuredClone(approval.binding);
      const checkedAt = now();
      validateApprovalBinding(binding, proposed.context, checkedAt);
      return binding.issuedAt <= checkedAt ? binding : null;
    } catch (error) {
      if (error instanceof ApprovalBindingError) return null;
      throw error;
    }
  }

  return async (
    input: MediatedAction,
    request: Omit<
      MediatedReservationRequest,
      'mediatorRequestId' | 'runRef' | 'actionDigest' | 'provider' | 'model'
    >,
    signal?: AbortSignal,
  ): Promise<MediatedDispatchResult<Result>> => {
    // Copy own enumerable properties before the first await, so neither a later caller mutation nor
    // an inherited property can change what is approved, reserved and dispatched.
    const proposed = action.parse(structuredClone(input));
    const digest = digestMediatedAction(proposed);
    const exactRequest = {
      ...structuredClone(request),
      mediatorRequestId: proposed.operationId,
      runRef: proposed.context.runId,
      actionDigest: digest,
      provider: proposed.provider,
      model: proposed.model,
    };
    if (signal?.aborted) return { outcome: 'refused', reason: 'canceled' };
    if ((await currentApproval(proposed, digest)) === null)
      return { outcome: 'refused', reason: 'approval' };
    // `budget.reserve` refuses an aborted signal itself, before it commits anything.
    if (!(await routingIsCurrent(proposed))) return { outcome: 'refused', reason: 'authority' };
    const reservation = await budget.reserve(exactRequest, signal);
    if (reservation.outcome === 'refused') return reservation;
    const { receipt } = reservation;
    if (reservation.outcome === 'replayed') return { outcome: 'replayed', receipt };
    // The authorization may have expired, been withdrawn, or raced an abort while storage committed.
    // Preserve the hold. Only the authority can attest that a release is safe.
    if (signal?.aborted) return { outcome: 'held', reason: 'canceled', receipt };
    if (!(await budget.claimDispatch(receipt)))
      return { outcome: 'held', reason: 'reservation', receipt };
    if (signal?.aborted) return { outcome: 'held', reason: 'canceled', receipt };
    const binding = await currentApproval(proposed, digest);
    if (binding === null) return { outcome: 'held', reason: 'approval', receipt };
    // The connection, funding, actor, scope or authority may have changed while storage committed.
    if (!(await routingIsCurrent(proposed)))
      return { outcome: 'held', reason: 'authority', receipt };
    if (signal?.aborted) return { outcome: 'held', reason: 'canceled', receipt };
    try {
      await approvalState.consume(binding, proposed.context, now());
    } catch (error) {
      if (error instanceof ApprovalBindingError)
        return { outcome: 'held', reason: 'approval', receipt };
      throw error;
    }
    if (signal?.aborted) return { outcome: 'held', reason: 'canceled', receipt };
    // Consuming the approval is asynchronous too. Read the host's authority once more, and let only
    // synchronous checks (abort, expiry) sit between that read and the dispatch call.
    if (!(await routingIsCurrent(proposed)))
      return { outcome: 'held', reason: 'authority', receipt };
    if (signal?.aborted) return { outcome: 'held', reason: 'canceled', receipt };
    if (now() >= binding.expiresAt) return { outcome: 'held', reason: 'approval', receipt };
    return {
      outcome: 'dispatched',
      result: await dispatch(proposed, structuredClone(receipt), signal),
      receipt,
    };
  };
}
