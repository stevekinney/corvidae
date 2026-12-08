import { sha256HexSync } from '@lostgradient/cryptography';
import {
  ApprovalBindingError,
  validateApprovalBinding,
  type ApprovalBindingPayload,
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
  approvalId: string;
  actionDigest: string;
  binding: ApprovalBindingPayload;
};

/** Bind the exact operation, target, action version, parameters and approval context. */
export function digestMediatedAction(input: MediatedAction): string {
  return sha256HexSync(JSON.stringify([1, action.parse(input)]));
}

/** Mediated dispatch depends on a current approval lookup and an atomic capacity reservation. */
export type MediatedOperationOptions<Result> = {
  budget: MediatedBudget;
  now: () => number;
  /** Read the decision from the authenticated operation owner. Caller-supplied approval data is not a decision. */
  resolveApproval: (action: MediatedAction) => Promise<MediatedApproval | null>;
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
  const { budget, now, resolveApproval, dispatch } = options;

  async function approvalExpiry(proposed: MediatedAction, digest: string): Promise<number | null> {
    const approval = await resolveApproval(action.parse(proposed));
    if (
      !approval ||
      approval.approvalId !== proposed.approvalId ||
      approval.actionDigest !== digest
    )
      return null;
    try {
      const checkedAt = now();
      validateApprovalBinding(approval.binding, proposed.context, checkedAt);
      return approval.binding.issuedAt <= checkedAt ? approval.binding.expiresAt : null;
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
    if ((await approvalExpiry(proposed, digest)) === null)
      return { outcome: 'refused', reason: 'approval' };
    const reservation = await budget.reserve(exactRequest, signal);
    if (reservation.outcome === 'refused') return reservation;
    const { receipt } = reservation;
    if (reservation.outcome === 'replayed') return { outcome: 'replayed', receipt };
    // The authorization may have expired, been withdrawn, or raced an abort while storage committed.
    // Preserve the hold. Only the authority can attest that a release is safe.
    if (signal?.aborted) return { outcome: 'held', reason: 'canceled', receipt };
    const expiresAt = await approvalExpiry(proposed, digest);
    if (expiresAt === null) return { outcome: 'held', reason: 'approval', receipt };
    if (signal?.aborted) return { outcome: 'held', reason: 'canceled', receipt };
    if (!(await budget.claimDispatch(receipt)))
      return { outcome: 'held', reason: 'reservation', receipt };
    if (signal?.aborted) return { outcome: 'held', reason: 'canceled', receipt };
    if (now() >= expiresAt) return { outcome: 'held', reason: 'approval', receipt };
    return {
      outcome: 'dispatched',
      result: await dispatch(proposed, structuredClone(receipt), signal),
      receipt,
    };
  };
}
