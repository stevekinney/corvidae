import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';

import {
  initializeProviderJournal,
  operationActivity,
  providerJournal,
} from './failure-activities';
import { unknownProviderOutcome, type OperationRequest } from './failure-contract';
import type { runRecoverableOperation } from './failure-workflow';
import {
  admittedInputsName,
  agentCommandName,
  type AgentCommand,
  type CommandReceipt,
  type LifecycleStart,
} from './lifecycle-contract';
import { agentCommandOptions } from './lifecycle-scenario';
import type { runAgentLifecycle } from './lifecycle-workflow';

export async function checkFailureSemantics(
  environment: TestWorkflowEnvironment,
  workflowsPath: string,
  activityWorkerEntry: string,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'corvidae-temporal-receipts-'));
  const journalPath = join(directory, 'provider.json');
  const workflowQueue = 'corvidae-failure-workflows';
  const activityQueue = 'corvidae-failure-activities';
  const workerOptions = {
    connection: environment.nativeConnection,
    taskQueue: workflowQueue,
    workflowsPath,
  };
  const { workflow } = environment.client;
  const runOperation = async (request: OperationRequest) => {
    const handle = await workflow.start<typeof runRecoverableOperation>('runRecoverableOperation', {
      workflowId: request.id,
      taskQueue: workflowQueue,
      args: [request, activityQueue],
    });
    const runId = handle.firstExecutionRunId;
    return {
      runId,
      handle: workflow.getHandle<typeof runRecoverableOperation>(handle.workflowId, runId, {
        followRuns: false,
      }),
    };
  };
  const accepted = {
    id: 'owner-command',
    kind: 'input',
    text: 'accepted before worker loss',
  } as const;
  const review = { id: 'pending-review', revision: 2 };
  const recoverable = { id: 'safe-provider-operation', policy: 'reuse-provider-receipt' } as const;
  const unknown = { id: 'unknown-provider-operation', policy: 'require-reconciliation' } as const;

  try {
    initializeProviderJournal(journalPath);
    const firstWorker = await Worker.create(workerOptions);
    const child = spawn(
      process.execPath,
      [
        activityWorkerEntry,
        environment.address,
        environment.namespace ?? 'default',
        activityQueue,
        journalPath,
      ],
      { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
    );
    let childDiagnostics = '';
    assert(child.stderr, 'The Activity Worker stderr is piped.');
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      childDiagnostics += chunk;
    });
    const stopped = once(child, 'close').then(
      ([code, signal]) => ({ kind: 'closed' as const, code, signal }),
      (error: unknown) => ({ kind: 'spawn-error' as const, error }),
    );
    const crash = await firstWorker.runUntil(async () => {
      try {
        const start: LifecycleStart = { sessionId: 'recover-command-session', review };
        const handle = await workflow.start<typeof runAgentLifecycle>('runAgentLifecycle', {
          workflowId: 'recover-command',
          taskQueue: workflowQueue,
          args: [start],
        });
        const commands = workflow.getHandle<typeof runAgentLifecycle>(
          handle.workflowId,
          handle.firstExecutionRunId,
          { followRuns: false },
        );
        // The caller retains its command identity. It never reads this Update's result.
        await commands.startUpdate<CommandReceipt, [AgentCommand]>(agentCommandName, {
          ...agentCommandOptions(accepted),
          waitForStage: 'ACCEPTED',
        });
        assert.deepEqual(await commands.query(admittedInputsName), [accepted.text]);
        const operation = await runOperation(recoverable);
        const outcome = await stopped;
        if (outcome.kind === 'spawn-error') throw outcome.error;
        assert.equal(outcome.signal, 'SIGKILL', childDiagnostics);
        assert.equal(outcome.code, null);
        assert.equal(childDiagnostics.trim(), '');
        return { commands, operation };
      } finally {
        child.kill();
        await stopped;
      }
    });

    const before = providerJournal(journalPath);
    assert.deepEqual(before.effects, [
      { operationId: recoverable.id, receiptId: `receipt/${recoverable.id}` },
    ]);
    const [firstAttempt] = before.attempts;
    assert(firstAttempt);
    assert.equal(before.attempts.length, 1);
    assert.equal(firstAttempt.operationId, recoverable.id);
    assert.equal(firstAttempt.attempt, 1);
    assert.equal(firstAttempt.runId, crash.operation.runId);

    const replacementActivities = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: activityQueue,
      activities: { performOperation: operationActivity(journalPath, false) },
    });
    const replacementWorkflow = await Worker.create(workerOptions);
    const histories = await replacementActivities.runUntil(() =>
      replacementWorkflow.runUntil(async () => {
        const { commands, operation } = crash;
        assert.deepEqual(
          await commands.executeUpdate<CommandReceipt, [AgentCommand]>(
            agentCommandName,
            agentCommandOptions(accepted),
          ),
          { commandId: accepted.id, status: 'admitted' },
        );
        assert.deepEqual(
          await commands.executeUpdate<CommandReceipt, [AgentCommand]>(
            agentCommandName,
            agentCommandOptions({ ...accepted, text: 'a different command payload' }),
          ),
          { commandId: accepted.id, status: 'conflict' },
        );
        assert.deepEqual(await commands.query(admittedInputsName), [accepted.text]);
        await commands.executeUpdate<CommandReceipt, [AgentCommand]>(
          agentCommandName,
          agentCommandOptions({
            id: 'close-review',
            kind: 'approval',
            reviewId: review.id,
            revision: review.revision,
            decision: 'deny',
          }),
        );
        const closed = await commands.result();
        assert.equal(closed.status, 'denied');
        const commandHistory = await commands.fetchHistory();
        const { updateId } = agentCommandOptions(accepted);
        const deliveries = commandHistory.events?.filter(
          (event) =>
            event.workflowExecutionUpdateCompletedEventAttributes?.meta?.updateId === updateId,
        );
        assert.equal(deliveries?.length, 1);

        assert.deepEqual(await operation.handle.result(), {
          status: 'recorded',
          receipt: before.effects[0],
        });
        const ambiguous = await runOperation(unknown);
        assert.deepEqual(await ambiguous.handle.result(), {
          status: 'needs-reconciliation',
          operationId: unknown.id,
        });
        const ambiguousHistory = await ambiguous.handle.fetchHistory();
        const rejected = ambiguousHistory.events?.find(
          (event) => event.activityTaskFailedEventAttributes,
        );
        const fault = rejected?.activityTaskFailedEventAttributes?.failure?.applicationFailureInfo;
        assert.equal(fault?.type, unknownProviderOutcome);
        assert.equal(fault?.nonRetryable, true);
        const recoveredHistory = await operation.handle.fetchHistory();
        const started = recoveredHistory.events?.find(
          (event) => event.activityTaskStartedEventAttributes,
        );
        assert.equal(started?.activityTaskStartedEventAttributes?.attempt, 2);
        return [
          { history: recoveredHistory, workflowId: operation.handle.workflowId },
          { history: ambiguousHistory, workflowId: ambiguous.handle.workflowId },
        ];
      }),
    );

    const after = providerJournal(journalPath);
    const retries = after.attempts.filter(({ operationId }) => operationId === recoverable.id);
    assert.deepEqual(retries, [firstAttempt, { ...firstAttempt, attempt: 2 }]);
    assert.deepEqual(
      after.attempts
        .filter(({ operationId }) => operationId === unknown.id)
        .map(({ attempt }) => attempt),
      [1],
    );
    assert.deepEqual(after.effects, [
      ...before.effects,
      { operationId: unknown.id, receiptId: `receipt/${unknown.id}` },
    ]);
    for (const { history, workflowId } of histories) {
      await Worker.runReplayHistory({ workflowsPath }, history, workflowId);
    }
    assert.deepEqual(providerJournal(journalPath), after);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
