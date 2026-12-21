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
const action = z.strictObject({
  operationId: identifier,
  target: identifier,
  actionVersion: identifier,
  parameters: z.string(),
  provider: identifier,
  model: identifier,
  approvalId: identifier,
  context: approvalContext,
});

/** A protected action with the operation owner's versioned serialization of its exact parameters. */
export type MediatedAction = z.infer<typeof action>;

/** A current approval returned by the authenticated operation owner. */
export type MediatedApproval = {
  /** Identifier of the current approval. */
  approvalId: string;
  /** Digest of the authorized action. */
  actionDigest: string;
  /** Binding issued with the approval. */
  binding: ApprovalBindingPayload;
};

/** Bind the exact operation, target, action version, parameters and approval context. */
export function digestMediatedAction(input: MediatedAction): string {
  return sha256HexSync(JSON.stringify([1, action.parse(input)]));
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
      reason: 'approval' | 'canceled' | 'reservation';
      receipt: MediatedReservationReceipt;
    }
  | { outcome: 'refused'; reason: 'approval' | 'capacity' | 'override' | 'canceled' };

/** Wrap the actual operation entry point. Each committed reservation can dispatch at most once through this wrapper. */
export function createMediatedOperation<Result>(options: MediatedOperationOptions<Result>) {
  const { budget, now, resolveApproval, approvalState, dispatch } = options;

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
    const proposed = action.parse(input);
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
    if (signal?.aborted) return { outcome: 'held', reason: 'canceled', receipt };
    try {
      await approvalState.consume(binding, proposed.context, now());
    } catch (error) {
      if (error instanceof ApprovalBindingError)
        return { outcome: 'held', reason: 'approval', receipt };
      throw error;
    }
    if (signal?.aborted) return { outcome: 'held', reason: 'canceled', receipt };
    if (now() >= binding.expiresAt) return { outcome: 'held', reason: 'approval', receipt };
    return {
      outcome: 'dispatched',
      result: await dispatch(proposed, structuredClone(receipt), signal),
      receipt,
    };
  };
}
