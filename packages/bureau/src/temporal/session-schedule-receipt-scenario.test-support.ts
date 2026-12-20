import assert from 'node:assert/strict';
import {
  createTemporalBureauExecution,
  createTemporalSessionActivities,
} from '@lostgradient/bureau/temporal';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { bundleWorkflowCode, DefaultLogger, Runtime, Worker } from '@temporalio/worker';
import { admitScheduleRename } from '../schedule-rename-capability';

const workflowsPath = process.argv[2];
assert(workflowsPath);
Runtime.install({ logger: new DefaultLogger('ERROR') });
const environment = await TestWorkflowEnvironment.createLocal({
  server: { extraArgs: ['--dynamic-config-value', 'limit.historyCount.suggestContinueAsNew=10'] },
});
const taskQueue = 'bureau-schedule-receipt-replay';
const driver = createTemporalBureauExecution({
  client: environment.client,
  taskQueue,
  resolveAgent: () => ({ revision: 'r1', maximumSteps: 1 }),
})('receipt-scope');
const schedules = driver.schedules!;
try {
  const workflowBundle = await bundleWorkflowCode({
    workflowsPath,
    logger: new DefaultLogger('ERROR'),
  });
  const worker = await Worker.create({
    taskQueue,
    connection: environment.nativeConnection,
    workflowBundle,
    activities: createTemporalSessionActivities({
      resolveAgent: () => undefined,
      schedules: { record: async () => {} },
    }),
  });
  await worker.runUntil(async () => {
    const created = await schedules.create({
      agentName: 'reporter',
      input: 'hi',
      principal: 'operator',
      spec: '1s',
    });
    const id = created.summary.id;
    const vacantId = `${id.slice(0, -1)}${id.endsWith('0') ? '1' : '0'}`;
    const admission = admitScheduleRename('reporter');
    assert.equal(await schedules.sealMissingForRename(vacantId, admission), 'sealed');
    assert.equal(await schedules.sealMissingForRename(vacantId, admission), 'sealed');
    await assert.rejects(
      environment.client.workflow.start('bureauScheduleController', {
        workflowId: vacantId,
        taskQueue,
        args: [],
        workflowIdReusePolicy: 'REJECT_DUPLICATE',
      }),
    );
    const refusal = await environment.client.workflow.getHandle(vacantId).describe();
    assert.equal(refusal.status.name, 'RUNNING');
    assert.equal(await schedules.sealMissingForRename(id, admission), 'controller');
    const originalRun = await schedules.transitionTarget(id);
    assert.equal(await schedules.pause(id, undefined, 'receipt-first', originalRun), true);
    let currentRun = originalRun;
    for (let index = 0; index < 100 && currentRun === originalRun; index += 1) {
      await schedules.resume(id);
      await schedules.pause(id);
      currentRun = await schedules.transitionTarget(id);
    }
    if (currentRun === originalRun) {
      await schedules.resume(id);
      await waitUntil(async () => (await schedules.transitionTarget(id)) !== originalRun, {
        message: 'the controller to continue as new after its next cadence',
      });
      currentRun = await schedules.transitionTarget(id);
      await schedules.pause(id);
    }
    assert.notEqual(currentRun, originalRun, 'the controller continued as new');
    assert.equal(await schedules.transitionApplied(id, 'receipt-first', originalRun), true);
    assert.equal(await schedules.transitionApplied(id, 'never-submitted', originalRun), false);
    const old = environment.client.workflow.getHandle(id, originalRun, { followRuns: false });
    await assert.rejects(
      old.executeUpdate('bureau/schedule/command', {
        updateId: 'never-submitted',
        args: [{ kind: 'resume', transitionKey: 'never-submitted', targetRunId: originalRun }],
      }),
    );
    const result = await environment.client.workflow
      .getHandle(id)
      .executeUpdate('bureau/schedule/command', {
        updateId: 'receipt-first',
        args: [{ kind: 'resume', transitionKey: 'receipt-first', targetRunId: originalRun }],
      });
    assert.deepEqual(result, {
      status: 'refused',
      message: 'The transition targeted a different controller Run.',
    });
    const latest = await schedules.get(id);
    assert.equal(latest?.status, 'paused');
  });
  process.stdout.write('Temporal schedule receipt continuation verified.\n');
} finally {
  await environment.teardown();
}
