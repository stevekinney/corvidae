/**
 * A Temporal session whose step ends in an error reads as a failed task with the failure a Weft
 * run gives for the same error (COR-3188), against a real Temporal server: the same agents run on
 * Weft and on Temporal in one Bureau, and each failed task's `failure` is compared field by field.
 */
import assert from 'node:assert/strict';

import { createBureau, type AgentExecutionReference } from '@lostgradient/bureau';
import {
  createTemporalBureauExecution,
  createTemporalSessionActivities,
} from '@lostgradient/bureau/temporal';
import { AgentRunError, createAgent, type GenerateFunction } from '@lostgradient/operative';
import { MemoryStorage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';
import { createTool, createToolbox } from 'armorer';
import { z } from 'zod';

const workflowsPath = process.argv[2];
assert(workflowsPath);
Runtime.install({ logger: new DefaultLogger('ERROR') });
const environment = await TestWorkflowEnvironment.createLocal();
const taskQueue = 'corvidae-bureau-failures';
const scope = 'corvidae-failures';
const principal = 'operator';

/** A model whose output its run refuses, with a code and kind of their own. */
const coded: GenerateFunction = async () => {
  throw new AgentRunError('The output is not valid.', { kind: 'output', code: 'INVALID_OUTPUT' });
};
/** A provider that throws a plain error, which Weft names `UNKNOWN`. */
const plain: GenerateFunction = async () => {
  throw new Error('The provider broke.');
};
/** Asks for a tool its toolbox's budget refuses, which ends the run with a tool error. */
const overBudget: GenerateFunction = async ({ conversation }) => {
  const last = conversation.getMessages().at(-1);
  if (last?.role === 'tool-result') return { content: 'Done.', toolCalls: [] };
  return { content: '', toolCalls: [{ id: 'call-over', name: 'lookup', arguments: {} }] };
};
/** Looks a record up in its first step, then refuses in its second, so the failure is at step 1. */
const secondStep: GenerateFunction = async ({ conversation }) => {
  const last = conversation.getMessages().at(-1);
  if (last?.role === 'tool-result') {
    throw new AgentRunError('The output is not valid.', { kind: 'output', code: 'INVALID_OUTPUT' });
  }
  return { content: '', toolCalls: [{ id: 'call-first', name: 'lookup', arguments: {} }] };
};
const lookup = createTool({
  name: 'lookup',
  description: 'Looks a record up.',
  input: z.object({}),
  execute: async () => 'Found.',
});

/** Each agent, by name, as both engines run it. */
const agents = {
  coded: () => ({ generate: coded }),
  plain: () => ({ generate: plain }),
  'over-budget': () => ({
    generate: overBudget,
    toolbox: createToolbox([lookup], { budget: { maxCalls: 0 } }),
  }),
  'second-step': () => ({ generate: secondStep, toolbox: createToolbox([lookup]) }),
} as const;
type AgentName = keyof typeof agents;
const names = Object.keys(agents) as AgentName[];
const isAgent = (name: string): name is AgentName => Object.hasOwn(agents, name);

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
      resolveAgent: (request) =>
        isAgent(request.agentName) ? agents[request.agentName]() : undefined,
    }),
  });
  const histories = await worker.runUntil(async () => {
    const bureau = await createBureau({
      id: scope,
      storage: new MemoryStorage(),
      agents: Object.fromEntries(names.map((name) => [name, createAgent(agents[name]())])),
      execution: createTemporalBureauExecution({
        client: environment.client,
        taskQueue,
        resolveAgent: (name) =>
          isAgent(name) ? { revision: `${name}-r1`, maximumSteps: 2 } : undefined,
      }),
    });
    try {
      const references: AgentExecutionReference[] = [];
      for (const name of names) {
        // On Weft: a task started through `bureau.tasks`, which settles failed.
        const weft = await bureau.tasks.start(name, `weft:${name}`, { principal });
        let weftView: Awaited<ReturnType<typeof bureau.tasks.get>>;
        await waitUntil(
          async () => {
            weftView = await bureau.tasks.get(weft.id);
            return weftView?.status === 'failed' && weftView.failure !== null;
          },
          { message: `the Weft task of ${name} to fail` },
        );
        // On Temporal: a Run of the same agent, read once its Workflow has closed.
        const started = await bureau.execution.start({
          principal,
          agentName: name,
          commandId: `temporal:${name}`,
          input: `temporal:${name}`,
        });
        assert(started.status === 'admitted', JSON.stringify(started));
        references.push(started.reference);
        await handle(started.reference).result();
        const temporalView = await bureau.tasks.get(started.reference.run.id);
        assert.equal(temporalView?.status, 'failed', `${name}: ${JSON.stringify(temporalView)}`);
        assert.equal(temporalView.finishReason, weftView?.finishReason, name);
        assert.deepEqual(temporalView.failure, weftView?.failure, name);
      }
      // The second-step agent failed after a step that settled, so both engines name step 1.
      const later = await bureau.tasks.get(references.at(-1)?.run.id ?? '');
      assert.deepEqual(later?.failure?.step, { index: 1, label: 'model' });
      return Promise.all(
        references.map(async (reference) => ({
          workflowId: handle(reference).workflowId,
          history: await handle(reference).fetchHistory(),
        })),
      );
    } finally {
      await bureau.dispose();
    }
  });
  // Every failed Run's history replays on the current Workflow code.
  for (const { history, workflowId } of histories) {
    await Worker.runReplayHistory({ workflowsPath }, history, workflowId);
  }
  process.stdout.write('Bureau Temporal failures verified.\n');
} finally {
  await environment.teardown();
}
