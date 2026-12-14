import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';

import { spawnPipedWithHangGuard, type PipedChildProcess } from '@lostgradient/testing/hang-guard';
import {
  ActivityFailure,
  ApplicationFailure,
  WorkflowFailedError,
  type Client,
} from '@temporalio/client';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';

import { closingDevelopmentServer, developmentServerReady } from './diagnostics';
import { exampleDefinition, exampleWorkflowName } from './example/deployment';
import type { runExampleAgent } from './example/workflow';

const [directory] = process.argv.slice(2);
if (directory === undefined) throw new Error('The installed example directory is required.');

Runtime.install({ logger: new DefaultLogger('ERROR') });
const environment = await TestWorkflowEnvironment.createLocal();
process.stderr.write(developmentServerReady);
try {
  const taskQueue = 'corvidae-installed-example';
  const args = [environment.address, environment.namespace ?? 'default', taskQueue];
  const worker = spawnPipedWithHangGuard([
    process.execPath,
    '--trace-deprecation',
    join(directory, 'dist', 'worker.js'),
    ...args,
  ]);
  const workerOutput = new Response(worker.stdout).text();
  const workerDiagnostics = new Response(worker.stderr).text();
  const client = spawnPipedWithHangGuard([
    process.execPath,
    join(directory, 'dist', 'run.js'),
    ...args,
  ]);
  let history: Awaited<ReturnType<typeof validateDeployment>>;
  let workerCode: number | null;
  try {
    history = await Promise.race([
      validateDeployment(environment.client, client, taskQueue),
      worker.exited.then(async (code) => {
        const diagnostics = await workerDiagnostics;
        throw new Error(`The installed Worker stopped before responding (${code}): ${diagnostics}`);
      }),
    ]);
  } finally {
    client.kill();
    worker.kill('SIGINT');
    workerCode = await worker.exited;
    process.stderr.write(await workerDiagnostics);
    await Promise.all([client.exited, workerOutput]);
  }
  assert.equal(workerCode, 0);
  const workflowsPath = await realpath(join(directory, 'workflow.ts'));
  await Worker.runReplayHistory({ workflowsPath }, history.events, history.workflowId);
} finally {
  process.stderr.write(closingDevelopmentServer);
  await environment.teardown();
}

async function validateDeployment(
  temporalClient: Client,
  client: PipedChildProcess,
  taskQueue: string,
) {
  const [output, diagnostics, code] = await Promise.all([
    new Response(client.stdout).text(),
    new Response(client.stderr).text(),
    client.exited,
  ]);
  assert.equal(code, 0, diagnostics);
  assert.equal(diagnostics, '');
  const result = JSON.parse(output) as Awaited<ReturnType<typeof runExampleAgent>>;
  assert.equal(result.workflowId, `agent-example/${result.sessionId}`);
  assert.equal(result.definition, exampleDefinition);
  assert.equal(result.text, 'Resumed with stored:example');

  const { workflow } = temporalClient;
  const exactRun = workflow.getHandle<typeof runExampleAgent>(result.workflowId, result.runId, {
    followRuns: false,
  });
  assert.deepEqual(await exactRun.result(), result);
  const history = await exactRun.fetchHistory();
  assert.equal(
    history.events?.filter((event) => event.activityTaskCompletedEventAttributes).length,
    2,
  );

  const unsupported = await workflow.start<typeof runExampleAgent>(exampleWorkflowName, {
    workflowId: 'unknown-definition-example',
    taskQueue,
    args: [{ sessionId: 'unknown-definition', definition: 'unavailable', prompt: 'Unused input' }],
  });
  await assert.rejects(unsupported.result(), (error: unknown) => {
    if (!(error instanceof WorkflowFailedError && error.cause instanceof ActivityFailure))
      return false;
    const failure = error.cause.cause;
    return (
      failure instanceof ApplicationFailure &&
      failure.type === 'UnknownDefinition' &&
      failure.nonRetryable
    );
  });
  return { events: history, workflowId: result.workflowId };
}
