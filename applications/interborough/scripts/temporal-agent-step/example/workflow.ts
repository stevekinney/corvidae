import {
  ActivityFailure,
  ApplicationFailure,
  CancelledFailure,
  condition,
  defineSignal,
  isCancellation,
  proxyActivities,
  setHandler,
  TimeoutFailure,
  workflowInfo,
} from '@temporalio/workflow';
import { openApproval } from 'sempiternal-web/approval/workflow';

import {
  approvedActionTarget,
  approvedActionVersion,
  reviseApprovalSignal,
  unknownProviderOutcome,
  withdrawApprovalSignal,
  type ApprovalActivities,
  type ApprovalSubject,
  type ToolArguments,
} from './approval-contract';
import type { ExampleStep } from './deployment';

interface ExampleRun {
  readonly sessionId: string;
  readonly definition: string;
  readonly prompt: string;
}

const { step } = proxyActivities<{ step: ExampleStep }>({
  startToCloseTimeout: '5 minutes',
  retry: { maximumAttempts: 1 },
});

export async function runExampleAgent({ sessionId, definition, prompt }: ExampleRun) {
  const first = await step({ definition, input: { prompt } });
  const second = await step({ definition, input: { snapshot: first.snapshot } });
  const { workflowId, runId } = workflowInfo();
  return { sessionId, workflowId, runId, definition, text: second.text };
}

interface ApprovedRun extends ExampleRun {
  /** How long a reviewer has, from the moment the request opens. */
  readonly approvalLifetimeMilliseconds?: number;
}

const { describeApproval } = proxyActivities<ApprovalActivities>({
  startToCloseTimeout: '1 minute',
});
const { performApprovedCall } = proxyActivities<ApprovalActivities>({
  startToCloseTimeout: '5 minutes',
  heartbeatTimeout: '3 seconds',
  retry: { maximumAttempts: 2, initialInterval: '1 millisecond' },
});

const reviseApproval = defineSignal<[ToolArguments]>(reviseApprovalSignal);
const withdrawApproval = defineSignal<[string]>(withdrawApprovalSignal);

/**
 * One agent step proposes a side-effecting call and parks. A reviewer decides on that exact call
 * through the approval protocol, and only an approval sends it.
 */
export async function runApprovedAgent({
  sessionId,
  definition,
  prompt,
  approvalLifetimeMilliseconds = 15 * 60_000,
}: ApprovedRun) {
  const { workflowId, runId } = workflowInfo();
  const run = { sessionId, workflowId, runId, definition };
  const revisions: ToolArguments[] = [];
  let withdrawal: string | undefined;
  let approval: ReturnType<typeof openApproval> | undefined;
  setHandler(reviseApproval, (next) => {
    revisions.push(next);
  });
  setHandler(withdrawApproval, (reason) => {
    withdrawal = reason;
    approval?.withdraw(reason);
  });

  const first = await step({ definition, input: { prompt } });
  const { pending } = first;
  if (pending === undefined) return { ...run, status: 'completed' as const, text: first.text };

  let subject: ApprovalSubject = {
    approvalId: `approval/${runId}`,
    operationId: `operation/${runId}`,
    runId,
    revision: 1,
    toolName: pending.toolName,
    arguments: pending.arguments,
  };
  const expiresAt = Date.now() + approvalLifetimeMilliseconds;
  const request = async (proposed: ApprovalSubject) => ({
    ...(await describeApproval(proposed)),
    approvalId: proposed.approvalId,
    revision: proposed.revision,
    action: {
      operation: proposed.toolName,
      target: approvedActionTarget,
      version: approvedActionVersion,
      summary: `Store the synthetic value "${proposed.arguments.value}".`,
    },
    expiresAt,
  });
  approval = openApproval(await request(subject));
  if (withdrawal !== undefined) approval.withdraw(withdrawal);

  try {
    while (approval.state.status === 'open') {
      await condition(() => approval?.state.status !== 'open' || revisions.length > 0);
      const next = revisions.shift();
      if (next === undefined || approval.state.status !== 'open') continue;
      const revised = { ...subject, revision: subject.revision + 1, arguments: next };
      const nextRequest = await request(revised);
      // A decision on the current revision, or expiry, may have settled it in the meantime.
      if (approval.state.status !== 'open') continue;
      approval.revise(nextRequest);
      subject = revised;
    }
  } catch (error) {
    // The approval closes itself as canceled; its settlement reports that.
    if (!isCancellation(error)) throw error;
  }
  const result = await approval.settled;

  if (result.status === 'canceled') {
    if (result.workflowCancellation) {
      throw new CancelledFailure('The approval was canceled with the Workflow.');
    }
    return { ...run, status: 'withdrawn' as const };
  }
  if (result.status === 'expired') return { ...run, status: 'expired' as const };
  if (result.receipt.outcome === 'rejected') return { ...run, status: 'rejected' as const };

  const needsReconciliation = {
    ...run,
    status: 'needs-reconciliation' as const,
    operationId: subject.operationId,
  };
  let outcome;
  try {
    outcome = await performApprovedCall(subject);
  } catch (error) {
    // An unreported outcome is unknown, whether the Activity said so or stopped answering.
    if (
      error instanceof ActivityFailure &&
      (error.cause instanceof TimeoutFailure ||
        (error.cause instanceof ApplicationFailure && error.cause.type === unknownProviderOutcome))
    ) {
      return needsReconciliation;
    }
    throw error;
  }
  if (outcome.status !== 'recorded') {
    return { ...run, status: outcome.status, reason: outcome.reason };
  }
  const second = await step({
    definition,
    input: {
      snapshot: first.snapshot,
      toolResult: { callId: pending.callId, content: outcome.receipt.result },
    },
  });
  return { ...run, status: 'completed' as const, text: second.text };
}
