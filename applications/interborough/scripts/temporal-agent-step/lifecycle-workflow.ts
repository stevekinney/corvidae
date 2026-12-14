import {
  condition,
  defineQuery,
  defineUpdate,
  executeChild,
  ParentClosePolicy,
  proxyActivities,
  setHandler,
  sleep,
  workflowInfo,
} from '@temporalio/workflow';

import type { StepRequest, StepResult } from './activity';
import {
  admittedInputsName,
  agentCommandName,
  commandPayload,
  type AgentCommand,
  type CommandReceipt,
  type ExecutionReference,
  type LifecycleStart,
} from './lifecycle-contract';

type LifecycleResult =
  | { readonly status: 'denied'; readonly execution: ExecutionReference }
  | {
      readonly status: 'completed';
      readonly execution: ExecutionReference;
      readonly child: { readonly execution: ExecutionReference; readonly result: string };
    };

const agentCommand = defineUpdate<CommandReceipt, [AgentCommand]>(agentCommandName);
const admittedInputs = defineQuery<readonly string[]>(admittedInputsName);

function executionReference(sessionId: string): ExecutionReference {
  const { workflowId, runId } = workflowInfo();
  return { sessionId, workflowId, runId };
}

/** Maps accepted input and approval to a timer and a child running the existing step boundary. */
export async function runAgentLifecycle(start: LifecycleStart): Promise<LifecycleResult> {
  const execution = executionReference(start.sessionId);
  const receipts = new Map<string, { payload: string; receipt: CommandReceipt }>();
  const inputs: string[] = [];
  let decision: 'approve' | 'deny' | undefined;
  let acceptingInput = true;
  setHandler(admittedInputs, () => [...inputs]);
  setHandler(agentCommand, (command) => {
    const payload = commandPayload(command);
    const prior = receipts.get(command.id);
    if (prior !== undefined) {
      return prior.payload === payload
        ? prior.receipt
        : { commandId: command.id, status: 'conflict' };
    }
    if (!acceptingInput || (command.kind === 'approval' && decision !== undefined)) {
      return { commandId: command.id, status: 'closed' };
    }
    if (command.kind === 'input') {
      inputs.push(command.text);
    } else {
      if (command.reviewId !== start.review.id || command.revision !== start.review.revision) {
        return { commandId: command.id, status: 'review-mismatch' };
      }
      decision = command.decision;
    }
    const receipt: CommandReceipt = { commandId: command.id, status: 'admitted' };
    receipts.set(command.id, { payload, receipt });
    return receipt;
  });

  await condition(() => decision === 'deny' || (decision === 'approve' && inputs.length > 0));
  acceptingInput = false;
  if (decision === 'deny') return { status: 'denied', execution };

  await sleep('1 millisecond');
  const child = await executeChild(runChildAgent, {
    args: [start.sessionId, JSON.stringify(inputs)],
    workflowId: `${execution.workflowId}/child/${execution.runId}`,
    parentClosePolicy: ParentClosePolicy.REQUEST_CANCEL,
  });
  return { status: 'completed', execution, child };
}

export async function runChildAgent(
  sessionId: string,
  value: string,
): Promise<{ execution: ExecutionReference; result: string }> {
  const { step } = proxyActivities<{ step(request: StepRequest): Promise<StepResult> }>({
    startToCloseTimeout: '5 minutes',
    retry: { maximumAttempts: 1 },
  });
  const first = await step({ value });
  const second = await step({ snapshot: first.snapshot });
  return { execution: executionReference(sessionId), result: second.text };
}

export async function runScheduledInvocation(
  sessionId: string,
  scheduleId: string,
): Promise<{ execution: ExecutionReference; scheduleId: string }> {
  return { execution: executionReference(sessionId), scheduleId };
}
