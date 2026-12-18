/**
 * Child agents on a Temporal-backed Bureau, as a Weft-backed Bureau runs them (COR-3187), against a
 * real Temporal server: a parent dispatches a child and waits for its answer, cancels it or has it
 * canceled with itself, a lost step result and two killed Workflow Workers start it once, the
 * child's answer passes the parent's guardrails, another principal cannot reach it, and Weft's
 * delegation limits hold across the tree. Its Activities run in this process; the Workflow Worker
 * of the restart case runs in the processes the test starts and kills.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

import { createBureau, type AgentExecutionReference, type Bureau } from '@lostgradient/bureau';
import {
  createTemporalBureauExecution,
  createTemporalSessionActivities,
  type TemporalChildAgentOptions,
} from '@lostgradient/bureau/temporal';
import type { GuardrailsOptions } from '@lostgradient/operative';
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { Context } from '@temporalio/activity';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { bundleWorkflowCode, DefaultLogger, Runtime, Worker } from '@temporalio/worker';
import {
  approvalOnlyPolicy,
  createProcessLocalApprovalStateStore,
  createTool,
  createToolbox,
  createToolResultCache,
} from 'armorer';
import { z } from 'zod';

import type { SessionActivities, StepRequest, StoredRunResult } from './contract';
import {
  APPROVAL_VERIFIED,
  APPROVAL_WORKER_DONE,
  APPROVAL_WORKER_KILL,
  APPROVAL_WORKER_START,
} from './session-approval-protocol.test-support';

const [workflowsPath] = process.argv.slice(2);
assert(workflowsPath);
const parentInput = createInterface({ input: process.stdin });
const parentLines = parentInput[Symbol.asyncIterator]();
Runtime.install({ logger: new DefaultLogger('ERROR') });
const environment = await TestWorkflowEnvironment.createLocal();
const directory = await mkdtemp(join(tmpdir(), 'corvidae-bureau-children-'));
const scope = 'corvidae-children';
const ALICE = 'alice';
const BOB = 'bob';

const DELEGATES = 'delegates to a Temporal child agent and returns its result';
const CANCELS = 'cancels and settles Temporal child agents as Weft does';
const ONCE = 'starts a Temporal child once across retries and Worker restarts';
const TAINT = 'carries taint between a Temporal parent and its child';
const OWNER = 'keeps Temporal child agents with their owner';
const LIMITS = "enforces Weft's delegation limits on Temporal children";

/** The task queues: unlimited, Weft's delegation limits, and Workflow Workers in processes. */
const QUEUE = 'corvidae-children';
const LIMITED_QUEUE = 'corvidae-children-limits';
const KILL_QUEUE = 'corvidae-children-kill';

/** Asks the test for a Worker process, or to kill the last one, and waits until it is done. */
async function askTest(line: string): Promise<void> {
  process.stdout.write(`${line}\n`);
  const answer = await parentLines.next();
  assert.equal(answer.value, APPROVAL_WORKER_DONE);
}

/** What every step and Activity did, in order. */
const journal: string[] = [];
const record = (event: string) => journal.push(event);
const count = (event: string) => journal.filter((entry) => entry === event).length;

/** Gates a step or Activity holds on until the scenario opens them. */
const gates = new Map<string, PromiseWithResolvers<void>>();
function gate(key: string): PromiseWithResolvers<void> {
  let held = gates.get(key);
  if (held === undefined) {
    held = Promise.withResolvers<void>();
    gates.set(key, held);
  }
  return held;
}

const DISPATCH = 'bureau__child-runs-dispatch';
const WAIT = 'bureau__child-runs-wait';
const CANCEL = 'bureau__child-runs-cancel';

type Call = { readonly name: string; readonly arguments: Record<string, unknown> };
/** What a step of a scripted agent sees: its input's ID, its answers so far and its children. */
interface Turn {
  readonly id: string;
  readonly answers: readonly Record<string, unknown>[];
  /** The children it started, by their run IDs, in the order it dispatched them. */
  readonly started: readonly string[];
}
/** Each step's calls; a step past the script answers with every answer it read, and stops. */
type Script = readonly ((turn: Turn) => readonly Call[])[];

const dispatch =
  (agent: string, suffix: string, parentCancellation?: 'cascade' | 'detach') =>
  ({ id }: Turn): Call => ({
    name: DISPATCH,
    arguments: {
      agent,
      input: `${id}:${suffix}`,
      ...(parentCancellation === undefined ? {} : { parentCancellation }),
    },
  });
const waitFor =
  (index: number) =>
  ({ started }: Turn): Call => ({ name: WAIT, arguments: { childRunId: started[index] } });
const cancelOf =
  (index: number) =>
  ({ started }: Turn): Call => ({ name: CANCEL, arguments: { childRunId: started[index] } });

/** The parent agents and the children each may dispatch. */
const PARENTS: Record<string, { readonly children: readonly string[]; readonly script: Script }> = {
  delegator: {
    children: ['helper'],
    script: [(turn) => [dispatch('helper', 'child')(turn)], (turn) => [waitFor(0)(turn)]],
  },
  cascader: {
    children: ['holder'],
    script: [
      (turn) => [
        dispatch('holder', 'cascade', 'cascade')(turn),
        dispatch('holder', 'detach', 'detach')(turn),
      ],
      (turn) => [waitFor(0)(turn)],
    ],
  },
  resilient: {
    children: ['failing', 'holder'],
    script: [
      (turn) => [dispatch('failing', 'failing')(turn)],
      (turn) => [waitFor(0)(turn)],
      (turn) => [dispatch('holder', 'held')(turn)],
      (turn) => [cancelOf(1)(turn)],
      (turn) => [waitFor(1)(turn)],
    ],
  },
  lossy: {
    children: ['helper'],
    script: [
      (turn) => [{ name: 'charge', arguments: { id: turn.id } }, dispatch('helper', 'child')(turn)],
      (turn) => [waitFor(0)(turn)],
    ],
  },
  killable: {
    children: ['gated'],
    script: [(turn) => [dispatch('gated', 'child')(turn)], (turn) => [waitFor(0)(turn)]],
  },
  tainter: {
    children: ['poisoner', 'helper'],
    script: [
      (turn) => [dispatch('poisoner', 'poisoner')(turn)],
      (turn) => [waitFor(0)(turn)],
      (turn) => [dispatch('helper', 'after')(turn)],
      (turn) => [waitFor(1)(turn)],
    ],
  },
  'limits-root': {
    children: ['nester', 'helper'],
    script: [
      (turn) => [dispatch('nester', 'nester')(turn)],
      (turn) => [waitFor(0)(turn)],
      (turn) => [dispatch('helper', 'over')(turn)],
    ],
  },
  nester: {
    children: ['nester-leaf'],
    script: [(turn) => [dispatch('nester-leaf', 'leaf')(turn)], (turn) => [waitFor(0)(turn)]],
  },
  'nester-leaf': {
    children: ['helper'],
    script: [(turn) => [dispatch('helper', 'deep')(turn)]],
  },
  'pair-root': {
    children: ['holder'],
    script: [
      (turn) => [
        dispatch('holder', 'first')(turn),
        dispatch('holder', 'second')(turn),
        dispatch('stranger', 'stranger')(turn),
      ],
      (turn) => [cancelOf(0)(turn)],
    ],
  },
};

/** The definition every agent is admitted or pinned with. */
const definition = { revision: 'children-r1', maximumSteps: 7 } as const;

/** A tool-result detector that taints the session when a result says `poisoned`. */
const tainting: GuardrailsOptions = {
  input: {
    action: 'warn',
    detectors: [
      {
        name: 'poison-detector',
        detect: async (text) => ({
          triggered: text.includes('poisoned'),
          confidence: 1,
          category: 'fixture-poison',
        }),
      },
    ],
  },
};

const APPROVAL_SECRET = 'corvidae-children-fixture-secret';
const approvals = createProcessLocalApprovalStateStore();
const savedEntries = new Map<string, string>();
const savedResults = createToolResultCache({
  store: {
    get: async (key: string) => savedEntries.get(key) ?? null,
    set: async (key: string, value: string) => {
      savedEntries.set(key, value);
    },
    delete: async (key: string) => {
      savedEntries.delete(key);
    },
    list: async (prefix: string) =>
      [...savedEntries.keys()].filter((key) => key.startsWith(prefix)),
  },
});

const toolbox = createToolbox(
  [
    createTool({
      name: 'hold',
      version: '1.0.0',
      description: 'Holds the Run until an owner approves it.',
      input: z.object({ id: z.string() }),
      policy: approvalOnlyPolicy(() => ({ decision: 'approval', reason: 'Held for the owner.' })),
      execute: async ({ id }) => `held:${id}`,
    }),
    createTool({
      name: 'charge',
      version: '1.0.0',
      description: 'Charges a card. Repeat-safe by its `id`.',
      input: z.object({ id: z.string() }),
      idempotencyKey: (input) => (input as { id: string }).id,
      execute: async ({ id }) => {
        record(`effect:charge:${id}`);
        return `charged:${id}`;
      },
    }),
  ],
  { approvalSecret: APPROVAL_SECRET, approvalStateStore: approvals },
);

/** The answers a step read, parsed, in order. */
function answersOf(conversation: {
  getMessages(): readonly { role: string; toolResult?: { content?: unknown } }[];
}): Record<string, unknown>[] {
  return conversation
    .getMessages()
    .filter((row) => row.role === 'tool-result')
    .map((row) => {
      const content = row.toolResult?.content;
      if (typeof content !== 'string') return content as Record<string, unknown>;
      try {
        return JSON.parse(content) as Record<string, unknown>;
      } catch {
        return { text: content };
      }
    });
}

/** The scripted step of `request`'s agent. */
function stepOf(request: StepRequest) {
  return async ({
    conversation,
  }: {
    conversation: Parameters<typeof answersOf>[0];
  }): Promise<{ content: string; toolCalls: Call[] }> => {
    const rows = conversation.getMessages() as readonly { role: string; content?: unknown }[];
    const first = rows.find((row) => row.role === 'user')?.content;
    const id = typeof first === 'string' ? first : 'unknown';
    const index = request.step - 1;
    if (index === 0) record(`run:${id}:${request.executionId}`);
    record(`taint:${id}:${request.step}:${String(request.taint !== undefined)}`);
    const answers = answersOf(conversation);
    switch (request.agentName) {
      case 'helper':
        return { content: `helped:${id}`, toolCalls: [] };
      case 'poisoner':
        return { content: 'The record says poisoned.', toolCalls: [] };
      case 'failing':
        throw new Error('The failing child failed.');
      case 'gated':
        record(`gated-running:${id}`);
        await gate(id).promise;
        return { content: `gated:${id}`, toolCalls: [] };
      case 'holder':
        return index === 0
          ? { content: '', toolCalls: [{ name: 'hold', arguments: { id } }] }
          : { content: `released:${id}`, toolCalls: [] };
    }
    const parent = Object.hasOwn(PARENTS, request.agentName)
      ? PARENTS[request.agentName]
      : undefined;
    assert(parent, `No agent "${request.agentName}".`);
    const started = answers.flatMap((answer) =>
      answer?.['outcome'] === 'started'
        ? [(answer['child'] as { childRunId: string }).childRunId]
        : [],
    );
    const script = parent.script[index];
    return script === undefined
      ? { content: `done:${id}`, toolCalls: [] }
      : { content: '', toolCalls: [...script({ id, answers, started })] };
  };
}

/** The Activities of a Worker whose child agents are `children`. */
function activities(children: TemporalChildAgentOptions): SessionActivities {
  return createTemporalSessionActivities({
    resolveAgent: (request) => ({
      toolbox,
      generate: stepOf(request) as never,
      ...(Object.hasOwn(PARENTS, request.agentName)
        ? { children: PARENTS[request.agentName]?.children ?? [] }
        : {}),
      ...(request.agentName === 'tainter' ? { guardrails: tainting } : {}),
    }),
    savedResults,
    approvalStateStore: approvals,
    children,
  });
}

/** Pins every agent but `stranger` as a child, as a host's catalog would. */
const pin: TemporalChildAgentOptions['resolveAgent'] = ({ agentName }) =>
  agentName === 'stranger' ? undefined : definition;

/** Loses the first attempt's result of the `lossy` parent's first step, after it ran. */
function losing(real: SessionActivities): SessionActivities {
  return {
    ...real,
    bureauDelegatingAgentStep: async (request) => {
      const outcome = await real.bureauDelegatingAgentStep(request);
      if (request.agentName === 'lossy' && request.step === 1) {
        const { attempt } = Context.current().info;
        record(`lossy-attempt:${attempt}`);
        if (attempt === 1) throw new Error('The step lost its result.');
      }
      return outcome;
    },
  };
}

/** Holds the `killable` parent's child after its preparation, until the scenario opens it. */
function holdingPreparation(real: SessionActivities): SessionActivities {
  return {
    ...real,
    bureauPrepareChildAgent: async (request) => {
      const prepared = await real.bureauPrepareChildAgent(request);
      if (request.parentAgentName === 'killable') {
        record('prepare-held');
        await gate('prepare').promise;
      }
      return prepared;
    },
  };
}

/** An error and each cause under it, as a Workflow failure nests the one that ended it. */
function causes(error: unknown): string {
  const lines: string[] = [];
  for (let at: unknown = error; at !== undefined && lines.length < 6;) {
    lines.push(at instanceof Error ? (at.stack ?? at.message) : JSON.stringify(at));
    at = at instanceof Error ? at.cause : undefined;
  }
  return lines.join('\nCaused by: ');
}

/** The tests a case failed in. Each failure is reported as it happens, so one run shows them all. */
const failures = new Set<string>();
async function check(test: string, name: string, run: () => Promise<void>): Promise<void> {
  // The case a hang stopped in is the one that started and never ended.
  process.stderr.write(`Case "${name}" started.\n`);
  try {
    await run();
    process.stderr.write(`Case "${name}" ended.\n`);
  } catch (error) {
    failures.add(test);
    process.stderr.write(`Case "${name}" of "${test}" failed: ${causes(error)}\n`);
  }
}

function handle(runId: string) {
  const [workflowId, run] = runId.split('@');
  assert(workflowId && run);
  return environment.client.workflow.getHandle(workflowId, run, { followRuns: false });
}

/** The Temporal status of a Run's Workflow, such as `RUNNING` or `CANCELLED`. */
async function workflowStatus(runId: string): Promise<string> {
  const description = await handle(runId).describe();
  return description.status.name;
}

function referenceOf(runId: string): AgentExecutionReference {
  return {
    version: 1,
    run: { kind: 'agent-run', scope, id: runId },
    session: { kind: 'session', scope, id: runId.split('@')[0] ?? '' },
  };
}

/** The run ID of the Run whose input was `id`, once its first step ran. */
async function runOf(id: string): Promise<string> {
  let found: string | undefined;
  await waitUntil(
    () => {
      found = journal.find((entry) => entry.startsWith(`run:${id}:`))?.slice(`run:${id}:`.length);
      return found !== undefined;
    },
    { message: `the Run of ${id} to take its first step` },
  );
  assert(found !== undefined);
  return found;
}

/** The answer of every call a Run's steps made, in order, once it ended with its final step. */
async function finalAnswers(runId: string): Promise<Record<string, unknown>[]> {
  const result = (await handle(runId).result()) as StoredRunResult;
  if (!result.content.startsWith('done:')) {
    // The step that stopped early says why, through its calls and their results.
    throw new Error(
      `${runId} answered no final step: ${JSON.stringify({
        ...result,
        conversation: undefined,
        steps: result.steps.map(({ step, toolCalls, results }) => ({
          step,
          toolCalls: toolCalls.map(({ name }) => name),
          results,
        })),
      }).slice(0, 6000)}`,
    );
  }
  return result.steps.flatMap(({ results }) =>
    results.map(({ content }) => content as Record<string, unknown>),
  );
}

/** Every Run the scenario started, whose closed histories it replays at its end. */
const replays = new Set<string>();

try {
  // One Workflow bundle for every Worker here and in the Worker processes.
  const { code } = await bundleWorkflowCode({ workflowsPath, logger: new DefaultLogger('ERROR') });
  const codePath = join(directory, 'workflows.js');
  await writeFile(codePath, code);
  const workflowBundle = { code };
  const host = (taskQueue: string): Promise<Bureau> =>
    createBureau({
      id: scope,
      storage: new MemoryStorage(),
      execution: createTemporalBureauExecution({
        client: environment.client,
        taskQueue,
        resolveAgent: (name) => (Object.hasOwn(PARENTS, name) ? definition : undefined),
      }),
    });
  const bureau = await host(QUEUE);
  const limited = await host(LIMITED_QUEUE);
  const killing = await host(KILL_QUEUE);
  const start = async (on: Bureau, agentName: string, id: string) => {
    const started = await on.execution.start({
      principal: ALICE,
      agentName,
      commandId: id,
      input: id,
    });
    assert.equal(started.status, 'admitted');
    replays.add(started.reference.run.id);
    return started.reference.run.id;
  };
  const ledger = textValueStore(new MemoryStorage());
  const workers = await Promise.all([
    Worker.create({
      connection: environment.nativeConnection,
      taskQueue: QUEUE,
      workflowBundle,
      activities: losing(activities({ resolveAgent: pin })),
    }),
    Worker.create({
      connection: environment.nativeConnection,
      taskQueue: LIMITED_QUEUE,
      workflowBundle,
      activities: activities({
        resolveAgent: pin,
        rootAuthority: { levels: 2, budget: { concurrentChildren: 1, totalDescendants: 2 } },
        ledger,
      }),
    }),
    // The restart case's Activities; its Workflows run in the Worker processes.
    Worker.create({
      connection: environment.nativeConnection,
      taskQueue: KILL_QUEUE,
      activities: holdingPreparation(activities({ resolveAgent: pin })),
    }),
  ]);
  const verified = (name: string) => {
    if (!failures.has(name)) process.stdout.write(`${APPROVAL_VERIFIED}${name}\n`);
  };
  /** The child Runs a parent started, read from the run IDs its children's first steps logged. */
  const childRun = (id: string, suffix: string) => runOf(`${id}:${suffix}`);

  const running = workers.map((worker) => worker.run());
  try {
    await Promise.all([
      check(DELEGATES, 'a parent dispatches, waits and reads its child', async () => {
        const parent = await start(bureau, 'delegator', 'delegated');
        const answers = await finalAnswers(parent);
        const child = await childRun('delegated', 'child');
        replays.add(child);
        const [childWorkflowId] = child.split('@');
        // AC1: Weft's dispatch and wait answers, in the parent's next steps.
        const started = answers[0] as { outcome: string; child: Record<string, unknown> };
        assert.equal(started.outcome, 'started');
        assert.deepEqual(Object.keys(started.child).toSorted(), [
          'chat',
          'childAgentName',
          'childRunId',
          'createdAt',
          'parentAgentName',
          'parentCancellation',
          'parentRunId',
          'principal',
          'recoveries',
          'revision',
          'schemaVersion',
          'status',
          'updatedAt',
          'workflow',
        ]);
        assert.deepEqual(
          { ...started.child, createdAt: 0, updatedAt: 0 },
          {
            schemaVersion: 2,
            parentRunId: parent,
            childRunId: child,
            parentAgentName: 'delegator',
            childAgentName: 'helper',
            status: 'running',
            revision: 1,
            createdAt: 0,
            updatedAt: 0,
            recoveries: 0,
            workflow: {
              kind: 'durable',
              workflowType: 'bureauChildAgentSession',
              workflowId: childWorkflowId,
            },
            parentCancellation: 'cascade',
            principal: ALICE,
            // The context the chain's root ran in: its session, and its first Run.
            chat: { contextId: parent.split('@')[0], incarnation: parent.split('@')[1] },
          },
        );
        const waited = answers[1] as { status: string; child: Record<string, unknown> };
        assert.equal(waited.status, 'settled');
        assert.equal(waited.child['status'], 'completed');
        assert.equal(waited.child['revision'], 2);
        assert.equal(typeof waited.child['settledAt'], 'number');
        assert.deepEqual(waited.child['outcome'], {
          finishReason: 'stop-condition',
          content: 'helped:delegated:child',
          parts: [{ type: 'text', text: 'helped:delegated:child' }],
        });
        // AC2: the child is a Run and a session of its own, which the parent's answer names.
        const childResult = await bureau.execution.result(referenceOf(child), ALICE);
        assert.equal(childResult.status, 'completed');
        assert.equal(
          childResult.status === 'completed' ? childResult.result.content : undefined,
          'helped:delegated:child',
        );
        const task = await bureau.tasks.get(child);
        assert.equal(task?.owner, ALICE);
        assert.deepEqual(task?.origin, {
          kind: 'agent',
          parentRunId: parent,
          parentContextId: parent.split('@')[0],
          agentName: 'delegator',
          toolCallId: ((await handle(parent).result()) as StoredRunResult).steps[0]?.toolCalls.find(
            (call) => call.name === DISPATCH,
          )?.id,
        });
        assert.notEqual(childWorkflowId, parent.split('@')[0]);
      }),

      check(OWNER, 'another principal cannot read or cancel the child', async () => {
        const parent = await start(bureau, 'delegator', 'owned');
        await finalAnswers(parent);
        const child = await childRun('owned', 'child');
        replays.add(child);
        // AC7: the child is its parent's owner's; another principal reaches it as it reaches a
        // run that does not exist, and its cancel changes nothing.
        const unknown = referenceOf(
          `bureau-${'0'.repeat(64)}@00000000-0000-4000-8000-000000000000`,
        );
        const task = await bureau.tasks.get(child);
        assert.equal(task?.owner, ALICE);
        assert.deepEqual(
          await bureau.execution.result(referenceOf(child), BOB),
          await bureau.execution.result(unknown, BOB),
        );
        assert.deepEqual(
          await bureau.execution.cancel(referenceOf(child), BOB),
          await bureau.execution.cancel(unknown, BOB),
        );
        assert.deepEqual(
          await bureau.execution.wait(referenceOf(child), BOB),
          await bureau.execution.wait(unknown, BOB),
        );
        const owned = await bureau.execution.result(referenceOf(child), ALICE);
        assert.equal(owned.status, 'completed');
      }),

      check(CANCELS, "a parent's cancel reaches its cascade child only", async () => {
        const parent = await start(bureau, 'cascader', 'cascaded');
        const cascade = await childRun('cascaded', 'cascade');
        const detach = await childRun('cascaded', 'detach');
        replays.add(cascade);
        replays.add(detach);
        for (const child of [cascade, detach]) {
          await waitUntil(
            async () => {
              const waited = await bureau.execution.wait(referenceOf(child), ALICE);
              return waited.status === 'waiting';
            },
            { message: `${child} to hold its call` },
          );
        }
        // AC3: the parent waits on its cascade child; its cancel cancels that child alone.
        const canceled = await bureau.execution.cancel(referenceOf(parent), ALICE);
        assert.equal(canceled.status, 'recorded');
        await assert.rejects(handle(parent).result());
        // The parent ends only once its cascade children have, so the child reads canceled now.
        assert.equal(await workflowStatus(cascade), 'CANCELLED');
        await assert.rejects(handle(cascade).result());
        const [parentTask, cascadeTask] = await Promise.all([
          bureau.tasks.get(parent),
          bureau.tasks.get(cascade),
        ]);
        assert.equal(parentTask?.status, 'canceled');
        assert.equal(cascadeTask?.status, 'canceled');
        assert.equal(await workflowStatus(detach), 'RUNNING');
        const detached = await bureau.execution.wait(referenceOf(detach), ALICE);
        assert.equal(detached.status, 'waiting');
        await bureau.execution.cancel(referenceOf(detach), ALICE);
        await assert.rejects(handle(detach).result());
      }),

      check(
        CANCELS,
        'a failed and a canceled child each answer, and the parent goes on',
        async () => {
          const parent = await start(bureau, 'resilient', 'resilient');
          const answers = await finalAnswers(parent);
          replays.add(await childRun('resilient', 'failing'));
          replays.add(await childRun('resilient', 'held'));
          // AC4: Weft's answers for a child that failed, and for one canceled on its own.
          const failed = answers[1] as {
            status: string;
            child: { status: string; outcome: object };
          };
          assert.equal(failed.status, 'settled');
          assert.equal(failed.child.status, 'failed');
          assert.match(
            String((failed.child.outcome as { reason?: string }).reason),
            /The failing child failed\./,
          );
          const cancel = answers[3] as {
            status: string;
            child: { status: string; outcome: object };
          };
          assert.equal(cancel.status, 'requested');
          assert.equal(cancel.child.status, 'aborted');
          assert.deepEqual(cancel.child.outcome, { reason: 'Canceled via Bureau' });
          const waited = answers[4] as { status: string; child: { status: string } };
          assert.equal(waited.status, 'settled');
          assert.equal(waited.child.status, 'aborted');
          const result = (await handle(parent).result()) as StoredRunResult;
          assert.equal(result.finishReason, 'stop-condition');
          assert.equal(result.steps.length, 6);
        },
      ),

      check(TAINT, "the parent's guardrails read the child's answer", async () => {
        const parent = await start(bureau, 'tainter', 'tainted');
        const answers = await finalAnswers(parent);
        replays.add(await childRun('tainted', 'poisoner'));
        replays.add(await childRun('tainted', 'after'));
        assert.equal(answers.length, 4);
        // AC6: the wait that read the flagged answer is step 2; every later step starts tainted.
        assert.deepEqual(
          [1, 2, 3, 4, 5].map((step) => count(`taint:tainted:${step}:true`)),
          [0, 0, 1, 1, 1],
        );
        // A child starts with none of its parent's taint, as a catalog dispatch does on Weft.
        assert.equal(count('taint:tainted:after:1:false'), 1);
        assert.equal(count('taint:tainted:poisoner:1:false'), 1);
      }),

      check(ONCE, 'a step that lost its result starts one child', async () => {
        const parent = await start(bureau, 'lossy', 'lossy');
        const answers = await finalAnswers(parent);
        const child = await childRun('lossy', 'child');
        replays.add(child);
        // AC5: the retry ran the step again; its effect and its child each happened once.
        assert.deepEqual(
          journal.filter((entry) => entry.startsWith('lossy-attempt:')),
          ['lossy-attempt:1', 'lossy-attempt:2'],
        );
        assert.equal(count('effect:charge:lossy'), 1);
        assert.equal(count(`run:lossy:child:${child}`), 1);
        assert.deepEqual(
          (answers[2] as { status: string; child: { outcome: object } }).child.outcome,
          {
            finishReason: 'stop-condition',
            content: 'helped:lossy:child',
            parts: [{ type: 'text', text: 'helped:lossy:child' }],
          },
        );
        await assertStartedByWorkflow(parent, [child]);
      }),

      check(LIMITS, 'depth and the tree-wide total hold across a tree', async () => {
        const root = await start(limited, 'limits-root', 'limited');
        const answers = await finalAnswers(root);
        const nester = await childRun('limited', 'nester');
        const leaf = await childRun('limited:nester', 'leaf');
        replays.add(nester);
        replays.add(leaf);
        // AC8: the leaf, at the last level, may dispatch no child.
        assert.deepEqual(await finalAnswers(leaf), [
          {
            outcome: 'rejected',
            code: 'depth-exhausted',
            reason: `grant delegation:${leaf} authorizes no further delegation`,
          },
        ]);
        // The root's total counts the leaf its child dispatched.
        assert.deepEqual(answers[2], {
          outcome: 'rejected',
          code: 'budget-exhausted',
          reason: `grant delegation:root:${root} has no totalDescendants budget left`,
        });
        const started = answers[0] as { child: Record<string, unknown> };
        assert.equal(started.child['grantId'], `delegation:${nester}`);
        assert.equal(started.child['parentGrantId'], `delegation:root:${root}`);
      }),

      check(LIMITS, 'concurrent children and the allowlist', async () => {
        const root = await start(limited, 'pair-root', 'paired');
        const answers = await finalAnswers(root);
        replays.add(await childRun('paired', 'first'));
        assert.equal((answers[0] as { outcome: string }).outcome, 'started');
        assert.deepEqual(answers[1], {
          outcome: 'rejected',
          code: 'budget-exhausted',
          reason: `grant delegation:root:${root} has no concurrentChildren budget left`,
        });
        assert.deepEqual(answers[2], {
          status: 'refused',
          reason: 'The calling agent is not allowed to dispatch "stranger".',
        });
        assert.equal((answers[3] as { status: string }).status, 'requested');
      }),

      check(ONCE, 'killed Workflow Workers start one child', async () => {
        const workerArguments = JSON.stringify([
          environment.address,
          environment.namespace ?? 'default',
          KILL_QUEUE,
          codePath,
        ]);
        await askTest(`${APPROVAL_WORKER_START}${workerArguments}`);
        const parent = await start(killing, 'killable', 'killed');
        // AC5: killed after the step's result, before the child starts.
        await waitUntil(() => count('prepare-held') === 1, {
          message: 'the dispatch to be prepared',
        });
        await askTest(APPROVAL_WORKER_KILL);
        await askTest(`${APPROVAL_WORKER_START}${workerArguments}`);
        gate('prepare').resolve();
        // Killed again while the child runs.
        await waitUntil(() => count('gated-running:killed:child') === 1, {
          message: 'the child to run',
        });
        await askTest(APPROVAL_WORKER_KILL);
        await askTest(`${APPROVAL_WORKER_START}${workerArguments}`);
        gate('killed:child').resolve();
        const answers = await finalAnswers(parent);
        const child = await childRun('killed', 'child');
        replays.add(child);
        assert.equal(count('gated-running:killed:child'), 1);
        assert.equal(count('prepare-held'), 1);
        assert.deepEqual((answers[1] as { child: { outcome: object } }).child.outcome, {
          finishReason: 'stop-condition',
          content: 'gated:killed:child',
          parts: [{ type: 'text', text: 'gated:killed:child' }],
        });
        await assertStartedByWorkflow(parent, [child]);
      }),
    ]);

    for (const name of [DELEGATES, CANCELS, TAINT, OWNER, LIMITS]) verified(name);

    // AC5, AC10: every Run's closed history replays on the current code.
    await check(ONCE, 'replays every parent and child history', async () => {
      const histories = await Promise.all(
        [...replays].map(async (runId) => ({
          workflowId: handle(runId).workflowId,
          history: await handle(runId).fetchHistory(),
        })),
      );
      const replayed = [];
      for await (const result of Worker.runReplayHistories({ workflowBundle }, histories)) {
        replayed.push(result);
      }
      assert.equal(replayed.length, histories.length);
      assert.deepEqual(
        replayed.filter((result) => result.error !== undefined),
        [],
      );
    });
    verified(ONCE);
  } finally {
    for (const worker of workers) worker.shutdown();
    await Promise.allSettled(running);
    await Promise.all([bureau.dispose(), limited.dispose(), killing.dispose()]);
  }
  assert.deepEqual([...failures], [], 'Every failed case is reported above.');
  process.stdout.write('Bureau Temporal child agents verified.\n');
} finally {
  // The test's answers hold this process open until it lets go of them.
  parentInput.close();
  process.stdin.destroy();
  await environment.teardown();
  await rm(directory, { recursive: true, force: true });
}

/**
 * AC12: each child was started by its parent's Workflow, once: the parent's history holds one
 * child start per child, and each child names the parent's Run as its parent, which no Activity
 * starting a Workflow through a client could give it.
 */
async function assertStartedByWorkflow(parent: string, children: readonly string[]) {
  const history = await handle(parent).fetchHistory();
  const initiated = (history.events ?? []).flatMap((event) => {
    const attributes = event.startChildWorkflowExecutionInitiatedEventAttributes;
    return attributes === null || attributes === undefined ? [] : [attributes.workflowId];
  });
  assert.deepEqual(
    initiated,
    children.map((child) => child.split('@')[0]),
  );
  for (const child of children) {
    const description = await handle(child).describe();
    assert.equal(description.parentExecution?.workflowId, parent.split('@')[0]);
    assert.equal(description.parentExecution?.runId, parent.split('@')[1]);
  }
}
