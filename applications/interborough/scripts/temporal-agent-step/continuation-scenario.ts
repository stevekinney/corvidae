import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';

import { waitUntil } from '@lostgradient/testing/wait-until';
import { activityInfo } from '@temporalio/activity';
import {
  CancelledFailure,
  WorkflowContinuedAsNewError,
  WorkflowFailedError,
  type Client,
  type WorkflowStartOptions,
} from '@temporalio/client';
import type { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';

import { agentStep, type StepRequest } from './activity';
import {
  parkedCheckpointName,
  type ContinuationResult,
  type DefinitionRevision,
} from './continuation-contract';
import type { runContinuableAgent as runUpgradedAgent } from './continuation-upgraded';
import type { runContinuableAgent } from './continuation-workflow';

function exactHandle(client: Client, workflowId: string, runId: string) {
  const handle = client.workflow.getHandle<typeof runContinuableAgent>(workflowId, runId, {
    followRuns: false,
  });
  return { workflowId, runId, handle };
}

export async function checkContinuation(
  environment: TestWorkflowEnvironment,
  workflowsPath: string,
): Promise<void> {
  const originalPath = join(dirname(workflowsPath), 'continuation-workflow.ts');
  const upgradedPath = join(dirname(workflowsPath), 'continuation-upgraded.ts');
  const originalQueue = 'corvidae-continuation-original';
  const successorQueue = 'corvidae-continuation-successor';
  // Reach the production rollover boundary after one committed Activity in this small fixture.
  const historyEventLimit = 1;
  const effects: string[] = [];
  const held = new Set<string>();
  const released: string[] = [];
  const calls: { runId: string; definition: DefinitionRevision; usesSnapshot: boolean }[] = [];
  const activitiesFor = (supported: readonly DefinitionRevision[]) => ({
    async pinnedStep(definition: DefinitionRevision, request: StepRequest) {
      assert(supported.includes(definition));
      const runId = activityInfo().workflowExecution?.runId;
      assert(runId);
      calls.push({ runId, definition, usesSnapshot: request.snapshot !== undefined });
      return agentStep({ ...request, value: definition }, () => effects.push(runId));
    },
    async holdCheckpoint(runId: string) {
      assert.equal(activityInfo().workflowExecution?.runId, runId);
      held.add(runId);
    },
    async releaseCheckpoint(runId: string) {
      assert.equal(activityInfo().workflowExecution?.runId, runId);
      held.delete(runId);
      released.push(runId);
    },
  });

  const original = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue: originalQueue,
    workflowsPath: originalPath,
    activities: activitiesFor(['fixture-v1']),
  });
  const start = async (workflowId: string, parkAfterResume: boolean, continueHistory: boolean) => {
    const options: WorkflowStartOptions<typeof runContinuableAgent> = {
      workflowId,
      taskQueue: continueHistory ? originalQueue : successorQueue,
      args: [
        {
          kind: 'start',
          sessionId: `session/${workflowId}`,
          parkAfterResume,
          historyEventLimit: continueHistory ? historyEventLimit : Number.MAX_SAFE_INTEGER,
          successorTaskQueue: successorQueue,
        },
      ],
    };
    const { workflow } = environment.client;
    const handle = continueHistory
      ? await workflow.start<typeof runContinuableAgent>('runContinuableAgent', options)
      : await workflow.start<typeof runUpgradedAgent>('runContinuableAgent', options);
    return exactHandle(environment.client, workflowId, handle.firstExecutionRunId);
  };
  const continued = await original.runUntil(async () => {
    const continueOne = async (workflowId: string, parkAfterResume: boolean) => {
      const predecessor = await start(workflowId, parkAfterResume, true);
      let successorId: string | undefined;
      await assert.rejects(predecessor.handle.result(), (error: unknown) => {
        assert(error instanceof WorkflowContinuedAsNewError);
        successorId = error.newExecutionRunId;
        return true;
      });
      assert(successorId);
      const history = await predecessor.handle.fetchHistory();
      const transition = history.events?.at(-1)?.workflowExecutionContinuedAsNewEventAttributes;
      assert.equal(transition?.newExecutionRunId, successorId);
      assert.equal(transition?.taskQueue?.name, successorQueue);
      assert.equal(
        history.events?.filter((event) => event.activityTaskCompletedEventAttributes).length,
        1,
      );
      const successor = exactHandle(environment.client, workflowId, successorId);
      return { predecessor, successor, history };
    };
    return [
      await continueOne('resume-agent', false),
      await continueOne('cancel-agent', true),
    ] as const;
  });

  const [resume, cancel] = continued;
  const originalRunIds = [resume.predecessor.runId, cancel.predecessor.runId];
  assert.deepEqual(effects, originalRunIds);
  assert.equal(calls.length, 2);

  const upgraded = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue: successorQueue,
    workflowsPath: upgradedPath,
    activities: activitiesFor(['fixture-v1', 'fixture-v2']),
  });
  const histories = await upgraded.runUntil(async () => {
    const qualify = (result: ContinuationResult, entry: typeof resume) => {
      const { predecessor, successor } = entry;
      assert.notEqual(predecessor.runId, successor.runId);
      assert.deepEqual(result.execution, {
        sessionId: `session/${predecessor.workflowId}`,
        workflowId: predecessor.workflowId,
        runId: successor.runId,
      });
      assert.equal(result.workerDefault, 'fixture-v2');
      assert.equal(result.definition, 'fixture-v1');
      assert.equal(result.checkpointRunId, predecessor.runId);
      assert(result.checkpointHistoryLength >= historyEventLimit);
      assert.equal(result.text, 'Resumed with stored:fixture-v1');
    };
    const resumed = await resume.successor.handle.result();
    qualify(resumed, resume);

    let parked: ContinuationResult | undefined;
    await waitUntil(
      async () => {
        parked = await cancel.successor.handle.query<ContinuationResult | undefined>(
          parkedCheckpointName,
        );
        return parked !== undefined;
      },
      { message: 'continued agent holding its checkpoint on the upgraded worker' },
    );
    assert(parked);
    qualify(parked, cancel);
    assert.deepEqual([...held], [cancel.successor.runId]);

    await cancel.successor.handle.cancel();
    await assert.rejects(
      cancel.successor.handle.result(),
      (error: unknown) =>
        error instanceof WorkflowFailedError && error.cause instanceof CancelledFailure,
    );
    assert.equal(held.size, 0);
    assert.deepEqual(released, [cancel.successor.runId]);
    const canceledHistory = await cancel.successor.handle.fetchHistory();
    const events = canceledHistory.events ?? [];
    const release = events.find(
      (event) =>
        event.activityTaskScheduledEventAttributes?.activityType?.name === 'releaseCheckpoint',
    );
    assert(release?.eventId);
    const releaseEventId = release.eventId.toString();
    const request = events.findIndex(
      (event) => event.workflowExecutionCancelRequestedEventAttributes,
    );
    const cleanup = events.findIndex(
      (event) =>
        event.activityTaskCompletedEventAttributes?.scheduledEventId?.toString() === releaseEventId,
    );
    const closed = events.findIndex((event) => event.workflowExecutionCanceledEventAttributes);
    assert(request >= 0 && request < cleanup && cleanup < closed);

    const fresh = await start('fresh-on-upgraded-worker', false, false);
    const newSession = await fresh.handle.result();
    assert.equal(newSession.definition, 'fixture-v2');
    assert.equal(newSession.checkpointRunId, fresh.runId);
    assert.equal(newSession.text, 'Resumed with stored:fixture-v2');
    assert.deepEqual(effects, [...originalRunIds, fresh.runId]);

    for (const { successor } of continued) {
      assert.deepEqual(
        calls.filter(({ runId }) => runId === successor.runId),
        [
          {
            runId: successor.runId,
            definition: 'fixture-v1',
            usesSnapshot: true,
          },
        ],
      );
    }
    const resumedHistory = await resume.successor.handle.fetchHistory();
    assert.equal(
      resumedHistory.events?.[0]?.workflowExecutionStartedEventAttributes?.continuedExecutionRunId,
      resume.predecessor.runId,
    );
    assert.equal(
      canceledHistory.events?.[0]?.workflowExecutionStartedEventAttributes?.continuedExecutionRunId,
      cancel.predecessor.runId,
    );
    return [
      { history: resumedHistory, workflowId: resume.successor.workflowId },
      { history: canceledHistory, workflowId: cancel.successor.workflowId },
    ];
  });

  const observedCalls = [...calls];
  const observedEffects = [...effects];
  const observedCleanup = [...released];
  for (const { history, predecessor } of continued) {
    await Worker.runReplayHistory({ workflowsPath: originalPath }, history, predecessor.workflowId);
    await Worker.runReplayHistory({ workflowsPath: upgradedPath }, history, predecessor.workflowId);
  }
  for (const { history, workflowId } of histories) {
    await Worker.runReplayHistory({ workflowsPath: upgradedPath }, history, workflowId);
  }
  assert.deepEqual(calls, observedCalls);
  assert.deepEqual(effects, observedEffects);
  assert.deepEqual(released, observedCleanup);
}
