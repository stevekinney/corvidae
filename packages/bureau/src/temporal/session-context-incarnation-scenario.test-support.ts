/**
 * A change to a Temporal context that names the incarnation a caller read leaves a context started
 * again since under the same ID untouched, as on Weft (COR-3188), against a real Temporal server.
 * The server deletes a Workflow only once its close is processed, which the dev server takes about
 * half a minute to do by default; this server skips that wait
 * (`history.transferProcessorEnsureCloseBeforeDelete`), so the second incarnation starts as soon as
 * the first is deleted.
 */
import assert from 'node:assert/strict';

import { createBureau, type AgentExecutionReference } from '@lostgradient/bureau';
import {
  createTemporalBureauExecution,
  createTemporalSessionActivities,
} from '@lostgradient/bureau/temporal';
import type { GenerateFunction } from '@lostgradient/operative';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';

const workflowsPath = process.argv[2];
assert(workflowsPath);
Runtime.install({ logger: new DefaultLogger('ERROR') });
const environment = await TestWorkflowEnvironment.createLocal({
  server: {
    extraArgs: ['--dynamic-config-value', 'history.transferProcessorEnsureCloseBeforeDelete=false'],
  },
});
const taskQueue = 'corvidae-bureau-incarnations';
const scope = 'corvidae-incarnations';
const principal = 'operator';

/** Answers each step at once. */
const echo: GenerateFunction = async () => ({ content: 'echo', toolCalls: [] });

function handle(reference: AgentExecutionReference) {
  const [workflowId, runId] = reference.run.id.split('@');
  assert(workflowId && runId);
  return environment.client.workflow.getHandle(workflowId, runId, { followRuns: false });
}

try {
  const worker = await Worker.create({
    taskQueue,
    connection: environment.nativeConnection,
    workflowsPath,
    activities: createTemporalSessionActivities({
      resolveAgent: (request) => (request.agentName === 'echo' ? { generate: echo } : undefined),
    }),
  });
  const histories = await worker.runUntil(async () => {
    const bureau = await createBureau({
      id: scope,
      execution: createTemporalBureauExecution({
        client: environment.client,
        taskQueue,
        resolveAgent: (name) =>
          name === 'echo' ? { revision: 'echo-r1', maximumSteps: 1 } : undefined,
      }),
    });
    try {
      const start = (input: string) =>
        bureau.execution.start({ principal, agentName: 'echo', commandId: 'reborn', input });
      const settled = async (reference: AgentExecutionReference) => {
        await handle(reference).result();
      };
      const born = await start('first life');
      assert(born.status === 'admitted');
      await settled(born.reference);
      const rebornId = born.reference.session.id;
      const firstRead = await bureau.contexts.get(rebornId);
      const firstLife = firstRead?.incarnation;
      assert(firstLife !== undefined);
      const firstDeletion = await bureau.contexts.delete(rebornId);
      assert.equal(firstDeletion.deleted, true);
      await waitUntil(
        async () => {
          try {
            await environment.client.workflow.getHandle(rebornId).describe();
            return false;
          } catch {
            return true;
          }
        },
        { message: 'the deleted context to be gone' },
      );
      // Nothing of the first incarnation is read back once it is gone.
      assert.equal(await bureau.contexts.get(rebornId), undefined);
      // The ID stays taken for the command that made it, until Temporal's retention removes the
      // record of the deletion, which this removes at once.
      await assert.rejects(() => start('first life'), { name: 'ContextDeletedError' });
      await assert.rejects(() => start('second life'), { name: 'ContextDeletedError' });
      const deletion = environment.client.workflow.getHandle(`${rebornId}-deleted`);
      const recorded = await deletion.describe();
      await environment.client.workflowService.deleteWorkflowExecution({
        namespace: environment.client.options.namespace,
        workflowExecution: { workflowId: recorded.workflowId, runId: recorded.runId },
      });
      await waitUntil(
        async () => {
          try {
            await deletion.describe();
            return false;
          } catch {
            return true;
          }
        },
        { message: 'the record of the deletion to be gone' },
      );
      const reborn = await start('second life');
      assert(reborn.status === 'admitted', JSON.stringify(reborn));
      await settled(reborn.reference);
      // Visibility lists the second incarnation's Run, and never again the deleted one's.
      let secondRead: Awaited<ReturnType<typeof bureau.contexts.get>>;
      await waitUntil(
        async () => {
          secondRead = await bureau.contexts.get(rebornId);
          const runs = secondRead?.runs ?? [];
          return (
            runs.length === 1 &&
            runs[0]?.runId === reborn.reference.run.id &&
            runs[0].status !== 'running'
          );
        },
        { message: 'the second incarnation to list its one closed Run, and no deleted one' },
      );
      const secondLife = secondRead?.incarnation;
      assert(secondLife !== undefined && secondLife !== firstLife);
      const stale = { incarnation: firstLife };
      assert.equal(await bureau.contexts.rename(rebornId, 'Stale', stale), undefined);
      assert.equal(await bureau.contexts.archive(rebornId, stale), undefined);
      assert.deepEqual(await bureau.contexts.delete(rebornId, stale), {
        deleted: false,
        tasks: [],
      });
      const untouched = await bureau.contexts.get(rebornId);
      assert.equal(untouched?.incarnation, secondLife);
      assert.equal(untouched.metadata['sessionTitle'], undefined);
      assert.equal(untouched.metadata['sessionArchivedAt'], undefined);
      return [
        {
          workflowId: handle(reborn.reference).workflowId,
          history: await handle(reborn.reference).fetchHistory(),
        },
      ];
    } finally {
      await bureau.dispose();
    }
  });
  // The second incarnation's Run replays on the current Workflow code.
  for (const { history, workflowId } of histories) {
    await Worker.runReplayHistory({ workflowsPath }, history, workflowId);
  }
  process.stdout.write('Bureau Temporal context incarnations verified.\n');
} finally {
  await environment.teardown();
}
