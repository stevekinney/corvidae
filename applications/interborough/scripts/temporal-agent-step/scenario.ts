import assert from 'node:assert/strict';

import { activityInfo } from '@temporalio/activity';
import { WorkflowFailedError } from '@temporalio/client';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';

import { agentStep, LOST_STEP_RESULT, type StepRequest } from './activity';
import { checkContinuation } from './continuation-scenario';
import { closingDevelopmentServer, developmentServerReady } from './diagnostics';
import { checkFailureSemantics } from './failure-scenario';
import { checkLifecycle } from './lifecycle-scenario';
import type { AgentStepScenario, runAgentSteps } from './workflow';

const [workflowsPath, activityWorkerEntry] = process.argv.slice(2);
if (workflowsPath === undefined || activityWorkerEntry === undefined) {
  throw new Error('The Temporal Workflow source and Activity Worker entry paths are required.');
}

Runtime.install({ logger: new DefaultLogger('ERROR') });
const environment = await TestWorkflowEnvironment.createLocal();
process.stderr.write(developmentServerReady);
try {
  const attempts: ReturnType<typeof activityInfo>[] = [];
  const effects: ReturnType<typeof activityInfo>[] = [];
  const taskQueue = 'corvidae-agent-step';
  const worker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue,
    workflowsPath,
    activities: {
      step(request: StepRequest) {
        attempts.push(activityInfo());
        return agentStep(request, (info) => effects.push(info));
      },
    },
  });
  const histories = await worker.runUntil(async () => {
    const start = async (workflowId: string, options: AgentStepScenario) => {
      const workflow = await environment.client.workflow.start<typeof runAgentSteps>(
        'runAgentSteps',
        {
          workflowId,
          taskQueue,
          args: [options],
        },
      );
      return environment.client.workflow.getHandle<typeof runAgentSteps>(
        workflow.workflowId,
        workflow.firstExecutionRunId,
        { followRuns: false },
      );
    };
    const normal = await start('normal', { failAfterFirstToolCall: false, maximumAttempts: 1 });
    assert.equal(await normal.result(), 'Resumed with stored:fixture');
    const normalHistory = await normal.fetchHistory();
    assert.equal(
      normalHistory.events?.filter((event) => event.activityTaskCompletedEventAttributes).length,
      2,
    );
    assert.equal(attempts.length, 2);
    assert.equal(effects.length, 1);

    const uncertain = await start('uncertain', {
      failAfterFirstToolCall: true,
      maximumAttempts: 1,
    });
    await assert.rejects(
      () => uncertain.result(),
      (error: unknown) => {
        assert(error instanceof WorkflowFailedError);
        assert(error.cause?.cause instanceof Error);
        assert.equal(error.cause.cause.message, LOST_STEP_RESULT);
        return true;
      },
    );
    assert.equal(attempts.length, 3);
    assert.equal(effects.length, 2);

    const retry = await start('retry', { failAfterFirstToolCall: true, maximumAttempts: 2 });
    assert.equal(await retry.result(), 'Resumed with stored:fixture');
    const retryEffects = effects.filter(
      (effect) => effect.workflowExecution?.workflowId === retry.workflowId,
    );
    assert.deepEqual(
      retryEffects.map((effect) => effect.attempt),
      [1, 2],
    );
    const [firstEffect, secondEffect] = retryEffects;
    assert(firstEffect?.workflowExecution && secondEffect?.workflowExecution);
    assert.equal(firstEffect.activityId, secondEffect.activityId);
    assert.equal(firstEffect.workflowExecution.runId, secondEffect.workflowExecution.runId);
    assert.equal(attempts.length, 6);
    const lifecycle = await checkLifecycle(environment.client, taskQueue);
    assert.equal(attempts.length, 8);
    assert.equal(effects.length, 5);
    return [{ history: normalHistory, workflowId: normal.workflowId }, lifecycle];
  });

  for (const { history, workflowId } of histories) {
    await Worker.runReplayHistory({ workflowsPath }, history, workflowId);
  }
  assert.equal(attempts.length, 8);
  assert.equal(effects.length, 5);
  await checkContinuation(environment, workflowsPath);
  await checkFailureSemantics(environment, workflowsPath, activityWorkerEntry);
} finally {
  process.stderr.write(closingDevelopmentServer);
  await environment.teardown();
}
