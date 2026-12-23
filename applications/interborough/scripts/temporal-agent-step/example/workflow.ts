import {
  ApplicationFailure,
  CancellationScope,
  CancelledFailure,
  condition,
  defineSignal,
  isCancellation,
  log,
  proxyActivities,
  setHandler,
  TemporalFailure,
  workflowInfo,
} from '@temporalio/workflow';
import { openApproval } from 'sempiternal-web/approval/workflow';

import {
  approvedActionTarget,
  approvedActionVersion,
  reviseApprovalSignal,
  withdrawApprovalSignal,
  type ApprovalActivities,
  type ApprovalSubject,
  type ToolArguments,
} from './approval-contract';
import type { ExampleStep } from './deployment';
import { toolArgumentsSchema, withdrawalReasonSchema } from './tool-arguments';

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

const { describeApproval, holdUnreportedCall } = proxyActivities<ApprovalActivities>({
  startToCloseTimeout: '1 minute',
});
const { performApprovedCall } = proxyActivities<ApprovalActivities>({
  startToCloseTimeout: '5 minutes',
  heartbeatTimeout: '3 seconds',
  retry: { maximumAttempts: 2, initialInterval: '1 millisecond' },
});

// A Signal payload is unchecked input, so each handler parses it.
const reviseApproval = defineSignal<[unknown]>(reviseApprovalSignal);
const withdrawApproval = defineSignal<[unknown]>(withdrawApprovalSignal);

/** A request the protocol refuses fails the Run. A plain error would retry its Workflow Task forever. */
function requestFailure(error: unknown) {
  if (error instanceof TemporalFailure) return error;
  return ApplicationFailure.nonRetryable(
    'The approval request could not be opened or revised.',
    'InvalidApprovalRequest',
  );
}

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
  setHandler(reviseApproval, (payload) => {
    const next = toolArgumentsSchema.safeParse(payload);
    if (next.success) revisions.push(next.data);
    else log.warn('Ignored a revision the tool would refuse.');
  });
  setHandler(withdrawApproval, (payload) => {
    // A withdrawal closes the request whatever its reason looks like.
    const reason = withdrawalReasonSchema.safeParse(payload);
    withdrawal = reason.success ? reason.data : 'Withdrawn without a readable reason';
    approval?.withdraw(withdrawal);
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
  try {
    approval = openApproval(await request(subject));
    if (withdrawal !== undefined) approval.withdraw(withdrawal);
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
    // An open approval closes itself as canceled; its settlement reports that.
    if (approval === undefined || !isCancellation(error)) throw requestFailure(error);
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

  let outcome;
  try {
    outcome = await performApprovedCall(subject);
  } catch (error) {
    // Once budget is reserved, a call that reports no outcome may have been sent, however it
    // stopped reporting. The reservation says so even when no Activity attempt could.
    const reserved = await CancellationScope.nonCancellable(() =>
      holdUnreportedCall(subject.operationId),
    );
    if (isCancellation(error) || !reserved) throw error;
    return {
      ...run,
      status: 'needs-reconciliation' as const,
      operationId: subject.operationId,
    };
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
