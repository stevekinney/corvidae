import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { waitUntil } from '@lostgradient/testing/wait-until';
import {
  CancelledFailure,
  ScheduleOverlapPolicy,
  WorkflowFailedError,
  type Client,
  type ScheduleHandle,
} from '@temporalio/client';

import {
  admittedInputsName,
  agentCommandName,
  commandPayload,
  type AgentCommand,
  type CommandReceipt,
  type ExecutionReference,
  type LifecycleStart,
} from './lifecycle-contract';
import type { runAgentLifecycle, runScheduledInvocation } from './lifecycle-workflow';

function exactHandle(client: Client, reference: ExecutionReference) {
  return client.workflow.getHandle<typeof runAgentLifecycle>(
    reference.workflowId,
    reference.runId,
    {
      followRuns: false,
    },
  );
}

export function agentCommandOptions(command: AgentCommand): {
  updateId: string;
  args: [AgentCommand];
} {
  // A digest lets a changed payload reach the workflow's command-ID check. The same update ID
  // for both payloads would let Temporal return its original result before that check ran.
  const updateId = createHash('sha256')
    .update(JSON.stringify([command.id, commandPayload(command)]))
    .digest('hex');
  return { updateId, args: [command] };
}

function submit(client: Client, reference: ExecutionReference, command: AgentCommand) {
  return exactHandle(client, reference).executeUpdate<CommandReceipt, [AgentCommand]>(
    agentCommandName,
    agentCommandOptions(command),
  );
}

async function scheduledExecution(client: Client, schedule: ScheduleHandle, occurrence: number) {
  await waitUntil(
    async () => {
      const description = await schedule.describe();
      return description.info.recentActions.length >= occurrence;
    },
    { message: `native schedule occurrence ${occurrence}` },
  );
  const description = await schedule.describe();
  const action = description.info.recentActions[occurrence - 1];
  assert(action);
  const { workflowId, firstExecutionRunId } = action.action.workflow;
  const execution = client.workflow.getHandle<typeof runScheduledInvocation>(
    workflowId,
    firstExecutionRunId,
    { followRuns: false },
  );
  const result = await execution.result();
  assert.equal(result.execution.workflowId, workflowId);
  assert.equal(result.execution.runId, firstExecutionRunId);
  return result;
}

async function checkSchedule(client: Client, taskQueue: string, sessionId: string): Promise<void> {
  const scheduleId = 'scheduled-agent';
  const schedule = await client.schedule.create<typeof runScheduledInvocation>({
    scheduleId,
    spec: { intervals: [{ every: '1 day' }] },
    state: { paused: true },
    policies: { overlap: ScheduleOverlapPolicy.BUFFER_ONE },
    action: {
      type: 'startWorkflow',
      workflowType: 'runScheduledInvocation',
      taskQueue,
      args: [sessionId, scheduleId],
      workflowId: 'scheduled-agent-execution',
    },
  });
  try {
    await schedule.trigger();
    const first = await scheduledExecution(client, schedule, 1);
    await schedule.trigger();
    const second = await scheduledExecution(client, schedule, 2);
    assert.equal(first.scheduleId, scheduleId);
    assert.equal(second.scheduleId, scheduleId);
    assert.equal(first.execution.sessionId, sessionId);
    assert.equal(second.execution.sessionId, sessionId);
    assert.notEqual(first.execution.runId, second.execution.runId);
  } finally {
    await schedule.delete();
  }
}

/** Exercise the supported control operations against the ordinary development server. */
export async function checkLifecycle(client: Client, taskQueue: string) {
  const start: LifecycleStart = {
    sessionId: 'agent-session',
    review: { id: 'review-1', revision: 3 },
  };
  const startExecution = async (workflowId: string): Promise<ExecutionReference> => {
    const handle = await client.workflow.start<typeof runAgentLifecycle>('runAgentLifecycle', {
      workflowId,
      taskQueue,
      args: [start],
      workflowIdReusePolicy: 'ALLOW_DUPLICATE',
    });
    return { sessionId: start.sessionId, workflowId, runId: handle.firstExecutionRunId };
  };
  const reference = await startExecution('lifecycle');
  const handle = exactHandle(client, reference);
  const first = { id: 'input-1', kind: 'input', text: 'first' } as const;
  const sameInput = { text: 'first', kind: 'input', id: 'input-1' } as const;
  const admitted = { commandId: first.id, status: 'admitted' };
  assert.deepEqual(
    await Promise.all([submit(client, reference, first), submit(client, reference, sameInput)]),
    [admitted, admitted],
  );
  assert.deepEqual(await submit(client, reference, sameInput), admitted);
  assert.deepEqual(await submit(client, reference, { ...first, text: 'changed' }), {
    commandId: first.id,
    status: 'conflict',
  });
  assert.deepEqual(
    await submit(client, reference, { id: 'input-2', kind: 'input', text: 'second' }),
    { commandId: 'input-2', status: 'admitted' },
  );
  assert.deepEqual(await handle.query<readonly string[]>(admittedInputsName), ['first', 'second']);

  const approval = {
    id: 'decision-1',
    kind: 'approval',
    reviewId: start.review.id,
    revision: start.review.revision,
    decision: 'approve',
  } as const;
  assert.deepEqual(await submit(client, reference, { ...approval, revision: 2 }), {
    commandId: approval.id,
    status: 'review-mismatch',
  });
  const approved = { commandId: approval.id, status: 'admitted' };
  assert.deepEqual(
    await Promise.all([submit(client, reference, approval), submit(client, reference, approval)]),
    [approved, approved],
  );
  const result = await handle.result();
  assert.deepEqual(result.execution, reference);
  assert(result.status === 'completed');
  assert.equal(result.child.execution.sessionId, start.sessionId);
  assert.notEqual(result.child.execution.runId, reference.runId);
  assert.equal(result.child.result, 'Resumed with stored:["first","second"]');

  const history = await handle.fetchHistory();
  const events = history.events ?? [];
  const timer = events.find(
    (event) => event.timerStartedEventAttributes,
  )?.timerStartedEventAttributes;
  assert(timer?.timerId);
  assert(events.some((event) => event.timerFiredEventAttributes?.timerId === timer.timerId));
  const child = events.find((event) => event.childWorkflowExecutionStartedEventAttributes)
    ?.childWorkflowExecutionStartedEventAttributes?.workflowExecution;
  assert.equal(child?.workflowId, result.child.execution.workflowId);
  assert.equal(child?.runId, result.child.execution.runId);

  const canceled = await startExecution(reference.workflowId);
  assert.equal(canceled.sessionId, reference.sessionId);
  assert.equal(canceled.workflowId, reference.workflowId);
  assert.notEqual(canceled.runId, reference.runId);
  const cancelHandle = exactHandle(client, canceled);
  assert.deepEqual(await cancelHandle.query<readonly string[]>(admittedInputsName), []);
  assert.deepEqual(await submit(client, canceled, first), admitted);
  await cancelHandle.cancel();
  await assert.rejects(
    cancelHandle.result(),
    (error: unknown) =>
      error instanceof WorkflowFailedError && error.cause instanceof CancelledFailure,
  );
  const [canceledState, earlierState] = await Promise.all([
    cancelHandle.describe(),
    handle.describe(),
  ]);
  assert.equal(canceledState.status.name, 'CANCELLED');
  assert.equal(earlierState.status.name, 'COMPLETED');

  const denied = await startExecution('lifecycle-deny');
  assert.deepEqual(await submit(client, denied, { ...approval, decision: 'deny' }), approved);
  assert.deepEqual(await exactHandle(client, denied).result(), {
    status: 'denied',
    execution: denied,
  });

  await checkSchedule(client, taskQueue, start.sessionId);
  return { history, workflowId: reference.workflowId };
}
