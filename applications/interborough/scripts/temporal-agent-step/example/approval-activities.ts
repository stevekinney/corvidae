import {
  createMediatedBudget,
  createMediatedOperation,
  type MediatedBudgetScope,
} from '@lostgradient/operative';
import type { PostgresStorage } from '@lostgradient/storage-postgres';
import { Context } from '@temporalio/activity';
import { ApplicationFailure, type Client } from '@temporalio/client';
import { APPROVAL_BINDING_VERSION, createProcessLocalApprovalStateStore } from 'armorer';
import { approvalMessageNames, approvalStateSchema } from 'sempiternal-web';

import { actionDigest, mediatedAction } from './action';
import {
  unknownProviderOutcome,
  type ApprovalActivities,
  type ApprovalSubject,
  type ApprovedCallOutcome,
  type ProviderReceipt,
} from './approval-contract';
import type { Provider } from './provider';

/** What one approved call costs against the budget. */
const callCost = '10';
const noReservation = 'Mediated reservation is unavailable.';
const reservationMovedOn =
  'Mediated transition conflicts with the current reservation revision or state.';

export function createApprovalActivities(options: {
  readonly client: Client;
  readonly storage: PostgresStorage;
  readonly provider: Provider;
  readonly budgetScope: MediatedBudgetScope;
}): ApprovalActivities {
  const { client, provider } = options;
  const budget = createMediatedBudget({
    storage: options.storage,
    scope: options.budgetScope,
    // A debit is authentic when the provider itself holds the receipt it cites.
    verifyReceipt: async (transition, request) => {
      if (transition.action !== 'settle' || transition.debit !== request.amount) return false;
      const receipt = await provider.lookup(request.mediatorRequestId);
      return receipt?.receiptId === transition.authorityReceiptRef;
    },
  });
  // Process-local single use is enough: the durable dispatch claim holds across processes.
  const approvals = createProcessLocalApprovalStateStore();

  async function settle({ operationId, receiptId }: ProviderReceipt): Promise<void> {
    const command = {
      action: 'settle' as const,
      reservationId: `reservation/${operationId}`,
      mediatorRequestId: operationId,
      transitionId: `settle/${operationId}`,
      debit: callCost,
      authorityReceiptRef: receiptId,
    };
    try {
      await budget.reconcile({ ...command, expectedRevision: 1 });
    } catch (error) {
      // An earlier attempt may have marked the reservation uncertain, which advanced its revision.
      await budget.reconcile({ ...command, expectedRevision: 2 }).catch(() => {
        throw error;
      });
    }
  }

  /**
   * Mark an outstanding reservation uncertain. Answers whether there is a reservation: repeating
   * this returns the first receipt, and one that already moved on is left as it is.
   */
  async function holdAsUncertain(operationId: string): Promise<boolean> {
    try {
      await budget.reconcile({
        action: 'mark-uncertain',
        reservationId: `reservation/${operationId}`,
        mediatorRequestId: operationId,
        transitionId: `uncertain/${operationId}`,
        expectedRevision: 1,
        reconciliationRef: `provider-lookup/${operationId}`,
      });
      return true;
    } catch (error) {
      if (error instanceof Error && error.message === noReservation) return false;
      if (error instanceof Error && error.message === reservationMovedOn) return true;
      throw error;
    }
  }

  function unknownOutcome(cause?: unknown): ApplicationFailure {
    return ApplicationFailure.create({
      type: unknownProviderOutcome,
      message: 'The provider holds no receipt for a call that may have reached it.',
      nonRetryable: true,
      ...(cause instanceof Error ? { cause } : {}),
    });
  }

  async function recorded(receipt: ProviderReceipt): Promise<ApprovedCallOutcome> {
    await settle(receipt);
    return { status: 'recorded', receipt };
  }

  async function dispatchOnce(subject: ApprovalSubject): Promise<ApprovedCallOutcome> {
    const { info, cancellationSignal } = Context.current();
    const { operationId } = subject;
    const found = await provider.lookup(operationId, cancellationSignal);
    if (found !== undefined) return recorded(found);

    let decidedAt = 0;
    let dispatched = false;
    const perform = createMediatedOperation<ProviderReceipt>({
      budget,
      // A Worker clock behind the Temporal server must not read a decision as made in the future.
      now: () => Math.max(Date.now(), decidedAt),
      resolveApproval: async (action) => {
        const state = approvalStateSchema.parse(
          await client.workflow
            .getHandle(info.workflowExecution!.workflowId, action.context.runId, {
              followRuns: false,
            })
            .query(approvalMessageNames.state),
        );
        const { decision } = state;
        if (state.status !== 'decided' || decision?.outcome !== 'approved') return null;
        decidedAt = decision.decidedAt;
        return {
          approvalId: state.approvalId,
          actionDigest: decision.actionDigest,
          binding: {
            ...action.context,
            approvalRevision: String(state.revision),
            version: APPROVAL_BINDING_VERSION,
            issuedAt: decision.decidedAt,
            expiresAt: state.expiresAt,
            nonce: `${state.approvalId}/${state.revision}`,
            replayScope: action.context.tenantId,
          },
        };
      },
      approvalState: {
        consume: async (binding, context, at) => {
          await approvals.issue(binding);
          await approvals.consume(binding, context, at);
        },
      },
      dispatch: (action, _reservation, signal) => {
        dispatched = true;
        return provider.perform(action.operationId, action.parameters, signal);
      },
    });

    let outcome;
    try {
      outcome = await perform(
        mediatedAction(subject),
        {
          reservationId: `reservation/${operationId}`,
          transitionId: `reserve/${operationId}`,
          amount: callCost,
        },
        cancellationSignal,
      );
    } catch (error) {
      if (!dispatched) throw error;
      // The request left this process. Only the provider knows what happened to it, and one that
      // cannot be asked has told us nothing.
      const receipt = await provider.lookup(operationId).catch(() => undefined);
      if (receipt !== undefined) return recorded(receipt);
      await holdAsUncertain(operationId);
      throw unknownOutcome(error);
    }
    if (outcome.outcome === 'dispatched') return recorded(outcome.result);
    // Another attempt holds the dispatch claim, so it may have sent the call.
    const claimedElsewhere =
      outcome.outcome === 'replayed' ||
      (outcome.outcome === 'held' && outcome.reason === 'reservation');
    // A later attempt can be refused before it reaches the earlier attempt's reservation.
    const earlierAttempt = outcome.outcome === 'refused' && info.attempt > 1;
    if (claimedElsewhere || earlierAttempt) {
      const receipt = await provider.lookup(operationId);
      if (receipt !== undefined) return recorded(receipt);
      if ((await holdAsUncertain(operationId)) || claimedElsewhere) throw unknownOutcome();
    }
    if (outcome.outcome === 'refused') return { status: 'refused', reason: outcome.reason };
    return { status: 'held', reason: outcome.outcome === 'held' ? outcome.reason : 'reservation' };
  }

  return {
    holdUnreportedCall: holdAsUncertain,
    async describeApproval(subject) {
      return { actionDigest: actionDigest(subject) };
    },
    async performApprovedCall(subject) {
      Context.current().heartbeat();
      const heartbeats = setInterval(() => Context.current().heartbeat(), 500);
      try {
        return await dispatchOnce(subject);
      } finally {
        clearInterval(heartbeats);
      }
    },
  };
}
