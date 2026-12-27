/**
 * COR-3643 — who a run billed and how its cost was worked out, as its task record keeps them. The
 * rows of the record table run through a real Bureau; a value a build cannot read is put in storage.
 */
import { EventType } from '@ag-ui/core';
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import {
  type BillingSource,
  createAgent,
  createSubagentTool,
  stopWhen,
  type TokenUsage,
} from '@lostgradient/operative';
import { createToolbox } from 'armorer';
import { afterEach, describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { runAgentInput, startRequest } from './http/ag-ui-fixtures.test-support.ts';
import { bureauMetadata, readAgUiStream } from './http/ag-ui-stream.test-support.ts';
import { createBureauHandler } from './http/create-bureau-handler.ts';
import { TASK_RECORD_KEY_PREFIX, type TaskView } from './task-registry.ts';
import type { TaskUsage } from './task-usage.ts';
import { createTemporalBureauExecution } from './temporal/driver.ts';
import { createFakeTemporal } from './temporal/fake-temporal.test-support.ts';
import {
  type FileBureauHarness,
  type FileBureauOptions,
  type Script,
  startFileBureau,
} from './testing/agent-file-bureau.test-support.ts';
import {
  agentFileText,
  KNOWN_MODEL,
  OTHER_MODEL,
} from './testing/agent-file-fixtures.test-support.ts';

const TOOL_CALL = [{ name: 'lookup-order', arguments: {} }];
const STEP: TokenUsage = {
  prompt: 50_000,
  completion: 10_000,
  total: 60_000,
  reportedCost: 0.25,
  billing: 'api-key',
};
const STEP_FIELDS: TaskUsage = {
  promptTokens: 50_000,
  completionTokens: 10_000,
  totalTokens: 60_000,
  costUsd: 0.25,
  costBasis: 'reported',
  billing: ['api-key'],
  runtime: 'local',
};
const ALL_FIELDS: TaskUsage = {
  promptTokens: 50_000,
  completionTokens: 0,
  totalTokens: 50_000,
  costUsd: 0.25,
  costBasis: 'reported',
  costIncomplete: true,
  billing: ['plan', 'unknown'],
  tokensUnstated: true,
  runtime: 'local',
};

const harnesses: FileBureauHarness[] = [];
afterEach(async () => {
  for (const harness of harnesses.splice(0).toReversed()) await harness.dispose();
});

/** A model that holds the call numbered `at` until it is released. */
function heldCall(at: number, answers: readonly (Awaited<ReturnType<Script>> | Error)[]) {
  const reached = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  let calls = 0;
  const script: Script = async () => {
    const call = calls;
    calls += 1;
    if (call === at) {
      reached.resolve();
      await gate.promise;
    }
    const answer = answers[call] ?? { content: 'Done.', usage: STEP };
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { script, reached: reached.promise, release: () => gate.resolve() };
}

async function start(
  dispatch: 'non-durable' | 'durable',
  scripts: { readonly parent: Script; readonly child?: Script },
  options: Omit<FileBureauOptions, 'scripts'> = {},
) {
  const harness = await startFileBureau({
    ...options,
    scripts: {
      'claude-opus-5-5': scripts.parent,
      ...(scripts.child === undefined ? {} : { 'claude-opus-5': scripts.child }),
    },
    overrides: { durable: dispatch === 'durable', ...options.overrides },
  });
  harnesses.push(harness);
  await harness.put('parent.md', agentFileText({ model: KNOWN_MODEL, tools: '[lookup-order]' }));
  await harness.put('child.md', agentFileText({ model: OTHER_MODEL }));
  await harness.bureau.agents.refresh();
  return harness;
}

/** The usage a task reads as now. */
async function usageIn(
  tasks: { readonly get: (id: string) => Promise<TaskView | undefined> },
  taskId: string,
) {
  const view = await tasks.get(taskId);
  return view?.usage;
}

/** What the task's record says once everything the Bureau wrote for its run has landed. */
async function recorded(bureau: FileBureauHarness['bureau'], taskId: string) {
  await bureau.internals.whenTaskRecorded(taskId);
  await bureau.internals.taskRegistry.flush();
  return usageIn(bureau.tasks, taskId);
}

/** Puts `fields` in the stored record of a task, as another version would have written them. */
async function storeField(storage: MemoryStorage, taskId: string, fields: object) {
  const kv = textValueStore(storage);
  const key = `${TASK_RECORD_KEY_PREFIX}${taskId}`;
  await kv.set(key, JSON.stringify({ ...JSON.parse((await kv.get(key))!), ...fields }));
}

const storeUsage = (storage: MemoryStorage, taskId: string, usage: object) =>
  storeField(storage, taskId, { usage });

describe.each(['non-durable', 'durable'] as const)(
  'the record of a run, %s dispatch',
  (dispatch) => {
    it('the same step total twice leaves one unchanged record', async () => {
      const storage = new MemoryStorage();
      const model = heldCall(1, [{ content: '', usage: STEP, toolCalls: TOOL_CALL }]);
      const { bureau } = await start(
        dispatch,
        { parent: model.script },
        { overrides: { durable: dispatch === 'durable', storage } },
      );
      const task = await bureau.tasks.start('parent', 'Go.');
      await model.reached;
      await bureau.internals.taskRegistry.flush();
      const stored = () => textValueStore(storage).get(`${TASK_RECORD_KEY_PREFIX}${task.id}`);
      const before = await stored();
      expect(JSON.parse(before!).usage).toEqual(STEP_FIELDS);

      await bureau.internals.taskRegistry.recordUsage(task.id, STEP_FIELDS);

      expect(await stored()).toBe(before);
      model.release();
      await task.result();
    });

    it('a settlement replaces the step figures, and a step written late is ignored', async () => {
      const { bureau } = await start(dispatch, {
        parent: heldCall(-1, [
          { content: '', usage: STEP, toolCalls: TOOL_CALL },
          { content: 'Done.', usage: { ...STEP, reportedCost: undefined, billing: 'plan' } },
        ]).script,
      });
      const task = await bureau.tasks.start('parent', 'Go.');
      await task.result();
      const settled = await recorded(bureau, task.id);
      expect(settled).toMatchObject({ costBasis: 'mixed', billing: ['api-key', 'plan'] });

      await bureau.internals.taskRegistry.recordUsage(task.id, STEP_FIELDS);

      expect(await recorded(bureau, task.id)).toEqual(settled);
    });

    it('a run whose calls were made and none priced has no cost and says it is incomplete', async () => {
      const { bureau } = await start(dispatch, { parent: () => 'Done.' });
      const task = await bureau.tasks.start('parent', 'Go.');
      const result = await task.result();

      expect(result.costEstimate).toBeUndefined();
      expect(await recorded(bureau, task.id)).toEqual({
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        costUsd: null,
        costIncomplete: true,
        billing: ['unknown'],
        tokensUnstated: true,
        runtime: 'local',
      });
    });

    it('a run canceled before its first call has no accounting field', async () => {
      const preparing = Promise.withResolvers<void>();
      const gate = Promise.withResolvers<void>();
      const { bureau, observed } = await start(
        dispatch,
        { parent: () => 'Done.' },
        {
          overrides: {
            durable: dispatch === 'durable',
            identity: {
              resolve: async () => {
                preparing.resolve();
                await gate.promise;
                return 'A Bureau.';
              },
            },
          },
        },
      );
      const task = await bureau.tasks.start('parent', 'Go.');
      await preparing.promise;
      await bureau.tasks.cancel(task.id);
      gate.resolve();
      await task.result();

      expect(observed).toEqual([]);
      expect(await recorded(bureau, task.id)).toEqual({
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        // Known: the agent's model has a price and was never called.
        costUsd: 0,
      });
    });

    it('a finished child leaves the parent its own figures, incomplete, and joins who both billed', async () => {
      const parent = heldCall(1, [{ content: '', usage: STEP, toolCalls: TOOL_CALL }]);
      const { bureau } = await start(dispatch, {
        parent: parent.script,
        child: () => ({ content: 'Child.', usage: { ...STEP, billing: 'plan' } }),
      });
      const task = await bureau.tasks.start('parent', 'Go.');
      await parent.reached;
      const child = await bureau.children.dispatch({
        parentRunId: task.id,
        agentName: 'child',
        input: 'Help.',
      });
      if (child.outcome !== 'started') throw new Error('expected a started child');
      await bureau.children.wait({ parentRunId: task.id, childRunId: child.child.childRunId });

      // On the record as the child ends, so a crash of this process keeps it.
      const withChild = {
        ...STEP_FIELDS,
        costIncomplete: true as const,
        billing: ['api-key', 'plan'] as const,
      };
      await bureau.internals.taskRegistry.flush();
      expect(await usageIn(bureau.tasks, task.id)).toEqual(withChild);

      parent.release();
      await task.result();
      expect(await recorded(bureau, task.id)).toEqual({
        ...withChild,
        promptTokens: 100_000,
        completionTokens: 20_000,
        totalTokens: 120_000,
        costUsd: 0.5,
      });
    });

    it('a child still running when the parent settles is unknown', async () => {
      const parent = heldCall(1, [{ content: '', usage: STEP, toolCalls: TOOL_CALL }]);
      const child = heldCall(0, [{ content: 'Child.', usage: { ...STEP, billing: 'plan' } }]);
      const { bureau } = await start(dispatch, { parent: parent.script, child: child.script });
      const task = await bureau.tasks.start('parent', 'Go.');
      await parent.reached;
      const dispatched = await bureau.children.dispatch({
        parentRunId: task.id,
        agentName: 'child',
        input: 'Help.',
        parentCancellation: 'detach',
      });
      if (dispatched.outcome !== 'started') throw new Error('expected a started child');
      await child.reached;
      parent.release();
      await task.result();

      const settled = await recorded(bureau, task.id);
      expect(settled).toMatchObject({ costIncomplete: true, billing: ['api-key', 'unknown'] });

      // The child ends after the parent's record is final.
      child.release();
      await bureau.children.wait({
        parentRunId: task.id,
        childRunId: dispatched.child.childRunId,
      });
      expect(await recorded(bureau, task.id)).toEqual(settled);
    });

    it.each([
      ['canceled', undefined],
      ['failed', new Error('The provider failed.')],
    ] as const)('a %s run keeps the fields of the calls it recorded', async (status, failure) => {
      const model = heldCall(1, [
        { content: '', usage: STEP, toolCalls: TOOL_CALL },
        failure ?? { content: 'Late.', usage: STEP },
      ]);
      const { bureau } = await start(dispatch, { parent: model.script });
      const task = await bureau.tasks.start('parent', 'Go.');
      await model.reached;
      if (status === 'canceled') await bureau.tasks.cancel(task.id);
      model.release();
      await task.result();

      const usage = await recorded(bureau, task.id);
      expect(await bureau.tasks.get(task.id)).toMatchObject({ status });
      expect(usage).toMatchObject({ costBasis: 'reported', runtime: 'local' });
      expect(usage?.billing).toContain('api-key');
    });

    it('a run the Bureau executes itself is local', async () => {
      const { bureau } = await start(dispatch, {
        parent: () => ({ content: 'Done.', usage: STEP }),
      });
      const task = await bureau.tasks.start('parent', 'Go.');
      await task.result();
      expect(await recorded(bureau, task.id)).toEqual(STEP_FIELDS);
    });
  },
);

it('a child agent called as a tool joins who the parent billed', async () => {
  const child = createAgent({
    name: 'child',
    generate: async () => ({
      content: 'Child.',
      toolCalls: [],
      usage: { ...STEP, billing: 'plan' },
    }),
  });
  let calls = 0;
  const parent = createAgent({
    name: 'parent',
    toolbox: createToolbox([
      createSubagentTool({
        name: 'delegate',
        description: 'Delegate',
        agent: child,
        agentName: 'child',
        input: z.object({}),
        toAgentInput: () => 'Help.',
      }),
    ]),
    generate: async () => {
      calls += 1;
      return calls === 1
        ? { content: '', usage: STEP, toolCalls: [{ name: 'delegate', arguments: {} }] }
        : { content: 'Done.', usage: STEP, toolCalls: [] };
    },
  });
  const harness = await startFileBureau({ agents: { parent } });
  harnesses.push(harness);
  const task = await harness.bureau.tasks.start('parent', 'Go.');
  const result = await task.result();
  expect(result.steps[0]?.results).toEqual([expect.objectContaining({ outcome: 'success' })]);
  expect(await recorded(harness.bureau, task.id)).toMatchObject({
    // A code agent with no price estimate states no cost.
    costUsd: null,
    costIncomplete: true,
    billing: ['api-key', 'plan'],
  });
});

describe.each([
  ['a call joins', true],
  // A child whose call was refused made none, so the record goes back to what it was.
  ['no call leaves', false],
] as const)('a child of an approved call that makes %s a record settled with', (_child, calls) => {
  it.each([
    ['a known source', STEP, false, ['api-key', 'unknown'], ['api-key', 'plan']],
    // The unknown the run settled with is its own, so the child's answer does not take it away.
    ['an unknown one', { ...STEP, billing: undefined }, false, ['unknown'], ['plan', 'unknown']],
    // A run recorded before sources were made calls nobody can name.
    ['the four fields of an older run', STEP, true, ['unknown'], ['plan', 'unknown']],
    // An older run's call that stated no usage reads as a new run that made no call does.
    ['four fields and no counts', undefined, true, ['unknown'], ['plan', 'unknown']],
  ] as const)('%s', async (_parent, usage, older, whileRunning, billing) => {
    const reached = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const child = createAgent({
      name: 'child',
      generate: async () => {
        reached.resolve();
        await gate.promise;
        if (!calls) throw new Error('The call was refused.');
        return { content: 'Child.', toolCalls: [], usage: { ...STEP, billing: 'plan' } };
      },
    });
    const parent = createAgent({
      name: 'parent',
      toolbox: createToolbox(
        [
          createSubagentTool({
            name: 'delegate',
            version: '1.0.0',
            description: 'Delegate',
            agent: child,
            agentName: 'child',
            input: z.object({}),
            toAgentInput: () => 'Help.',
          }),
        ],
        {
          approvalSecret: 'late-child-secret',
          policy: {
            beforeExecute: () => ({
              allow: false as const,
              status: 'needs_approval' as const,
              reason: 'Approval required',
              action: { message: 'Approve the delegation' },
            }),
          },
        },
      ),
      generate: async () => ({
        content: '',
        ...(usage === undefined ? {} : { usage }),
        toolCalls: [{ id: 'call-1', name: 'delegate', arguments: {} }],
      }),
      costEstimation: { model: KNOWN_MODEL },
      stopWhen: stopWhen.toolOutcome('action_required'),
    });
    const storage = new MemoryStorage();
    const harness = await startFileBureau({ agents: { parent }, overrides: { storage } });
    harnesses.push(harness);
    const { bureau } = harness;
    const task = await bureau.tasks.start('parent', 'Go.');
    await task.result();
    let before = await recorded(bureau, task.id);
    expect(before?.billing).toEqual([usage?.billing ?? 'unknown']);
    if (usage !== undefined) expect(before).toMatchObject({ costUsd: 0.25 });
    if (older) {
      const { promptTokens, completionTokens, totalTokens, costUsd } = before!;
      if (usage === undefined)
        expect([promptTokens, completionTokens, totalTokens]).toEqual([0, 0, 0]);
      before = { promptTokens, completionTokens, totalTokens, costUsd };
      await storeUsage(storage, task.id, before);
    }

    const [review] = bureau.reviews.list();
    const approved = bureau.reviews.resolve({
      id: review!.id,
      decision: 'approve',
      principal: 'operator',
    });
    await reached.promise;
    const meanwhile = await recorded(bureau, task.id);
    gate.resolve();
    await approved;
    expect(meanwhile).toMatchObject({ costIncomplete: true, billing: [...whileRunning] });

    expect(await recorded(bureau, task.id)).toEqual({
      ...before!,
      ...(calls ? { costIncomplete: true, billing: [...billing] } : {}),
    });
  });
});

it.each([
  ['neither made a call', [], ['api-key'], undefined],
  ['only the first to finish made one', ['plan'], ['api-key', 'plan'], true],
] as const)(
  'a settled record two late children join, when %s',
  async (_name, first, billing, costIncomplete) => {
    const { bureau } = await start('non-durable', {
      parent: () => ({ content: 'Done.', usage: STEP }),
    });
    const task = await bureau.tasks.start('parent', 'Go.');
    await task.result();
    expect(await recorded(bureau, task.id)).toEqual(STEP_FIELDS);
    const registry = bureau.internals.taskRegistry;

    await registry.recordLateChildBilling(task.id, 'first');
    await registry.recordLateChildBilling(task.id, 'second');
    await registry.recordLateChildBilling(task.id, 'first', first);
    expect(await usageIn(bureau.tasks, task.id)).toMatchObject({
      costIncomplete: true,
      billing: [...billing, 'unknown'],
    });
    await registry.recordLateChildBilling(task.id, 'second', []);

    expect(await usageIn(bureau.tasks, task.id)).toEqual({
      ...STEP_FIELDS,
      ...(costIncomplete === undefined ? {} : { costIncomplete }),
      billing: [...billing],
    });
  },
);

describe('late children of one run in two processes', () => {
  type Finish = readonly ['a' | 'b', string, readonly BillingSource[]];

  /** One settled run, and a registry of it in each of two Bureaus over one storage. */
  async function twoProcesses() {
    const storage = new MemoryStorage();
    const { bureau } = await start(
      'non-durable',
      { parent: () => ({ content: 'Done.', usage: STEP }) },
      { overrides: { storage } },
    );
    const task = await bureau.tasks.start('parent', 'Go.');
    await task.result();
    expect(await recorded(bureau, task.id)).toEqual(STEP_FIELDS);
    const other = await startFileBureau({ overrides: { storage } });
    harnesses.push(other);
    const processes = {
      a: bureau.internals.taskRegistry,
      b: other.bureau.internals.taskRegistry,
    };
    return { storage, processes, taskId: task.id, bureau, other: other.bureau };
  }

  const PLAN: Finish = ['a', 'first', ['plan']];
  it.each<[string, Finish[], BillingSource[]]>([
    ['the other then makes no call', [PLAN, ['b', 'second', []]], ['api-key', 'plan']],
    ['the other then bills none', [PLAN, ['b', 'second', ['none']]], ['api-key', 'none', 'plan']],
    ['the other first makes no call', [['b', 'second', []], PLAN], ['api-key', 'plan']],
    ['the other first bills none', [['b', 'second', ['none']], PLAN], ['api-key', 'none', 'plan']],
    [
      'three finish across both',
      [['b', 'second', ['none']], PLAN, ['b', 'third', []]],
      ['api-key', 'none', 'plan'],
    ],
    [
      'three finish and the last bills someone unknown',
      [['b', 'third', []], PLAN, ['b', 'second', ['unknown']]],
      ['api-key', 'plan', 'unknown'],
    ],
  ])('keep what each billed when %s', async (_name, finishes, billing) => {
    const { processes, taskId, bureau } = await twoProcesses();
    for (const [where, child] of finishes) {
      await processes[where].recordLateChildBilling(taskId, child);
    }

    const billed = new Set<BillingSource>(['api-key']);
    for (const [index, [where, child, sources]] of finishes.entries()) {
      await processes[where].recordLateChildBilling(taskId, child, sources);
      for (const source of sources) billed.add(source);
      const running = index < finishes.length - 1;
      // Whoever is still running is unknown, whichever process it runs in.
      expect(await usageIn(bureau.tasks, taskId)).toEqual({
        ...STEP_FIELDS,
        costIncomplete: true,
        billing: [...new Set([...billed, ...(running ? ['unknown' as const] : [])])].toSorted(),
      });
    }
    expect(await usageIn(bureau.tasks, taskId)).toMatchObject({ billing });
  });

  it('leave the record as it was when none of them made a call', async () => {
    const { processes, taskId, bureau } = await twoProcesses();
    await processes.a.recordLateChildBilling(taskId, 'first');
    await processes.b.recordLateChildBilling(taskId, 'second');
    await processes.a.recordLateChildBilling(taskId, 'first', []);
    await processes.b.recordLateChildBilling(taskId, 'second', []);
    expect(await usageIn(bureau.tasks, taskId)).toEqual(STEP_FIELDS);
  });

  it('stay unknown when the process of one ends before it does', async () => {
    const { processes, taskId, bureau, other } = await twoProcesses();
    await processes.b.recordLateChildBilling(taskId, 'lost');
    await other.dispose();
    await processes.a.recordLateChildBilling(taskId, 'first');
    await processes.a.recordLateChildBilling(taskId, 'first', ['plan']);
    expect(await usageIn(bureau.tasks, taskId)).toEqual({
      ...STEP_FIELDS,
      costIncomplete: true,
      billing: ['api-key', 'plan', 'unknown'],
    });
  });

  it('keep every write when both processes write at once', async () => {
    const { processes, taskId, bureau } = await twoProcesses();
    await Promise.all([
      processes.a.recordLateChildBilling(taskId, 'first'),
      processes.b.recordLateChildBilling(taskId, 'second'),
    ]);
    await Promise.all([
      processes.a.recordLateChildBilling(taskId, 'first', ['plan']),
      processes.b.recordLateChildBilling(taskId, 'second', ['none']),
    ]);
    expect(await usageIn(bureau.tasks, taskId)).toEqual({
      ...STEP_FIELDS,
      costIncomplete: true,
      billing: ['api-key', 'none', 'plan'],
    });
  });
});

it('a Temporal run states no runtime', async () => {
  const temporal = createFakeTemporal();
  const driver = createTemporalBureauExecution({
    client: temporal.client,
    taskQueue: 'queue',
    resolveAgent: () => ({ revision: 'r1', maximumSteps: 2 }),
  })('scope');
  const started = await driver.start({
    principal: 'owner',
    agentName: 'echo',
    commandId: 'one',
    input: 'Go.',
  });
  if (started.status !== 'admitted') throw new Error('expected an admitted run');
  // Temporal reports no usage at all, so there is nothing to say a runtime on.
  expect(await usageIn(driver.tasks!, started.reference.run.id)).toBeNull();
});

/** A Bureau whose agent `parent` leaves a record with all five fields, and the storage it is in. */
async function bureauOfEveryField() {
  const storage = new MemoryStorage();
  const harness = await start(
    'durable',
    {
      parent: heldCall(-1, [
        {
          content: '',
          usage: {
            prompt: 50_000,
            completion: 0,
            total: 50_000,
            unstated: ['completion'],
            reportedCost: 0.25,
            billing: 'plan',
          },
          toolCalls: TOOL_CALL,
        },
        'Done.',
      ]).script,
    },
    { overrides: { id: 'accounting', durable: true, storage } },
  );
  return { storage, harness };
}

/** One finished run whose record holds all five fields, over a storage a second Bureau can open. */
async function runWithEveryField() {
  const { storage, harness } = await bureauOfEveryField();
  const task = await harness.bureau.tasks.start('parent', 'Go.');
  await task.result();
  return { storage, harness, taskId: task.id };
}

it('serves every field where a task is listed, read, inspected and canceled, and on RUN_FINISHED', async () => {
  const { harness } = await bureauOfEveryField();
  const handler = createBureauHandler(harness.bureau, {
    unauthenticatedAccess: 'allow',
    agUi: {},
  });
  const frames = await readAgUiStream(await handler(startRequest(runAgentInput(), {}, 'parent')));
  const { promptTokens, completionTokens, totalTokens, ...rest } = ALL_FIELDS;
  const finished = frames.at(-1)!.event as { type: string; usage?: unknown };
  expect(finished.type).toBe(EventType.RUN_FINISHED);
  expect(finished.usage).toEqual([
    { inputTokens: promptTokens, outputTokens: completionTokens, totalTokens, ...rest },
  ]);

  const taskId = String(bureauMetadata(frames[0]!.event)['runId']);
  expect(await recorded(harness.bureau, taskId)).toEqual(ALL_FIELDS);
  const answer = async (method: string, params: object) => {
    const response = await handler(
      new Request('http://localhost/jsonrpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }),
    );
    return ((await response.json()) as { result: unknown }).result;
  };
  const served = expect.objectContaining({ id: taskId, usage: ALL_FIELDS });
  expect(await answer('bureau.tasks.list', {})).toMatchObject({ tasks: [served] });
  expect(await answer('bureau.tasks.get', { taskId })).toEqual(served);
  expect(await answer('bureau.tasks.inspect', { taskId })).toMatchObject({ task: served });
  expect(await answer('bureau.tasks.cancel', { taskId })).toMatchObject({ task: served });
});

it('RUN_FINISHED waits for the settlement that is still being written', async () => {
  const held = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  /** Holds every write of a task's usage until the gate opens. */
  class HoldingStorage extends MemoryStorage {
    override async conditionalBatch(
      ...parameters: Parameters<MemoryStorage['conditionalBatch']>
    ): ReturnType<MemoryStorage['conditionalBatch']> {
      const writesUsage = parameters[1].some(
        (operation) =>
          operation.type === 'put' &&
          operation.key.includes(TASK_RECORD_KEY_PREFIX) &&
          new TextDecoder().decode(operation.value).includes('"usage"'),
      );
      if (writesUsage) {
        held.resolve();
        await gate.promise;
      }
      return super.conditionalBatch(...parameters);
    }
  }
  const { bureau } = await start(
    'durable',
    { parent: heldCall(-1, []).script },
    { overrides: { id: 'accounting', durable: true, storage: new HoldingStorage() } },
  );
  const handler = createBureauHandler(bureau, { unauthenticatedAccess: 'allow', agUi: {} });
  let ended = false;
  const reading = readAgUiStream(
    await handler(startRequest(runAgentInput(), {}, 'parent')),
  ).finally(() => {
    ended = true;
  });
  // A stream that ends with no write held fails below instead of waiting for one.
  await Promise.race([held.promise, reading]);
  await quietFor(50);
  const endedEarly = ended;
  gate.resolve();

  const frames = await reading;
  const finished = frames.at(-1)!.event as { type: string; usage?: unknown };
  expect(finished.type).toBe(EventType.RUN_FINISHED);
  expect(finished.usage).toMatchObject([{ billing: ['api-key'], costBasis: 'reported' }]);
  expect(endedEarly).toBe(false);
});

it('keeps every field after the settlement and after the Bureau is opened again', async () => {
  const { storage, harness, taskId } = await runWithEveryField();
  expect(await recorded(harness.bureau, taskId)).toEqual(ALL_FIELDS);

  await harness.bureau.dispose();
  const reopened = await startFileBureau({ overrides: { storage } });
  harnesses.push(reopened);

  expect(await usageIn(reopened.bureau.tasks, taskId)).toEqual(ALL_FIELDS);
});

it('stores a later write that changes only the new fields', async () => {
  const model = heldCall(1, [{ content: '', usage: STEP, toolCalls: TOOL_CALL }]);
  const { bureau } = await start('non-durable', { parent: model.script });
  const task = await bureau.tasks.start('parent', 'Go.');
  await model.reached;
  await waitUntil(async () => (await usageIn(bureau.tasks, task.id)) !== null);
  const registry = bureau.internals.taskRegistry;
  const { costBasis: _basis, ...unpriced } = STEP_FIELDS;
  for (const changed of [
    { ...STEP_FIELDS, costBasis: 'mixed' as const },
    { ...STEP_FIELDS, costIncomplete: true as const },
    { ...STEP_FIELDS, billing: ['api-key', 'plan'] as const },
    { ...STEP_FIELDS, billing: ['plan'] as const },
    { ...STEP_FIELDS, tokensUnstated: true as const },
    { ...STEP_FIELDS, runtime: 'hosted' as const },
    unpriced,
  ]) {
    await registry.recordUsage(task.id, changed);
    expect(await usageIn(registry, task.id)).toEqual(changed);
  }
  model.release();
  await task.result();
});

describe('a stored usage', () => {
  const COUNTS = { promptTokens: 3, completionTokens: 2, totalTokens: 5, costUsd: null };

  /** What the finished run's task reads as with `usage` in its stored record. */
  async function readWith(usage: object) {
    const { storage, harness, taskId } = await runWithEveryField();
    await recorded(harness.bureau, taskId);
    await storeUsage(storage, taskId, usage);
    return harness.bureau.tasks.get(taskId);
  }

  it('with no new field reads as it did', async () => {
    const view = await readWith(COUNTS);
    expect(view?.usage).toEqual(COUNTS);
  });

  it.each([
    ['costBasis', 'guessed'],
    ['costIncomplete', false],
    ['billing', []],
    ['billing', ['plan', 'api-key']],
    ['billing', ['plan', 'plan']],
    ['billing', ['metered']],
    ['billing', 'plan'],
    ['tokensUnstated', false],
    ['runtime', 'moon'],
  ] as const)('with a wrong %s (%j) reads as one with a wrong count', async (field, value) => {
    const wrongCount = await readWith({ ...COUNTS, promptTokens: 'three' });
    const wrongField = await readWith({ ...COUNTS, [field]: value });
    // The figures are not served, and the run they belong to still is.
    for (const view of [wrongCount, wrongField]) {
      expect(view).toMatchObject({ status: 'completed', usage: null });
    }
  });

  it.each([
    ['names none', [], false],
    ['names one', ['child'], true],
    // Nobody can say that the children it named have finished.
    ['is damaged', 'child', true],
    ['is damaged inside', ['child', 3], true],
  ] as const)('whose list of late children %s is readable', async (_name, stored, running) => {
    const { storage, harness, taskId } = await runWithEveryField();
    await recorded(harness.bureau, taskId);
    await storeField(storage, taskId, { usage: STEP_FIELDS, lateChildren: stored });

    const unknown = { ...STEP_FIELDS, costIncomplete: true, billing: ['api-key', 'unknown'] };
    const reads = running ? unknown : STEP_FIELDS;
    expect(await harness.bureau.tasks.get(taskId)).toMatchObject({ status: 'completed' });
    expect(await usageIn(harness.bureau.tasks, taskId)).toEqual(reads as TaskUsage);
    // Another child that comes and goes changes nothing of that.
    const registry = harness.bureau.internals.taskRegistry;
    await registry.recordLateChildBilling(taskId, 'other');
    await registry.recordLateChildBilling(taskId, 'other', []);
    expect(await usageIn(harness.bureau.tasks, taskId)).toEqual(reads as TaskUsage);
  });

  it('serves no field a newer version added', async () => {
    const view = await readWith({ ...COUNTS, invoice: 'one' });
    expect(view?.usage).toEqual(COUNTS);
  });
});
