/**
 * COR-3643 — who a run billed and how its cost was worked out, as its task record keeps them. The
 * rows of the record table run through a real Bureau; a value a build cannot read is put in storage.
 */
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { createAgent, createSubagentTool, type TokenUsage } from '@lostgradient/operative';
import { createToolbox } from 'armorer';
import { afterEach, describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { TASK_RECORD_KEY_PREFIX } from './task-registry.ts';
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

/** What the task's record says once everything the Bureau wrote for its run has landed. */
async function recorded(bureau: FileBureauHarness['bureau'], taskId: string) {
  await bureau.internals.whenTaskRecorded(taskId);
  await bureau.internals.taskRegistry.flush();
  return (await bureau.tasks.get(taskId))?.usage;
}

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

      expect(await recorded(bureau, task.id)).toEqual(settled!);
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
      expect((await bureau.tasks.get(task.id))?.usage).toEqual(withChild);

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
      expect(await recorded(bureau, task.id)).toEqual(settled!);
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
      expect((await bureau.tasks.get(task.id))?.status).toBe(status);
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
  expect((await driver.tasks!.get(started.reference.run.id))?.usage).toBeNull();
});

/** One finished run whose record holds all five fields, over a storage a second Bureau can open. */
async function runWithEveryField() {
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
    { overrides: { durable: true, storage } },
  );
  const task = await harness.bureau.tasks.start('parent', 'Go.');
  await task.result();
  return { storage, harness, taskId: task.id };
}

it('keeps every field after the settlement and after the Bureau is opened again', async () => {
  const { storage, harness, taskId } = await runWithEveryField();
  expect(await recorded(harness.bureau, taskId)).toEqual(ALL_FIELDS);

  await harness.bureau.dispose();
  const reopened = await startFileBureau({ overrides: { storage } });
  harnesses.push(reopened);

  expect((await reopened.bureau.tasks.get(taskId))?.usage).toEqual(ALL_FIELDS);
});

it('stores a later write that changes only the new fields', async () => {
  const model = heldCall(1, [{ content: '', usage: STEP, toolCalls: TOOL_CALL }]);
  const { bureau } = await start('non-durable', { parent: model.script });
  const task = await bureau.tasks.start('parent', 'Go.');
  await model.reached;
  await waitUntil(async () => (await bureau.tasks.get(task.id))?.usage !== null);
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
    expect((await registry.get(task.id))?.usage).toEqual(changed);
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
    const kv = textValueStore(storage);
    const key = `${TASK_RECORD_KEY_PREFIX}${taskId}`;
    await kv.set(key, JSON.stringify({ ...JSON.parse((await kv.get(key))!), usage }));
    return harness.bureau.tasks.get(taskId);
  }

  it('with no new field reads as it did', async () => {
    expect((await readWith(COUNTS))?.usage).toEqual(COUNTS);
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

  it('serves no field a newer version added', async () => {
    expect((await readWith({ ...COUNTS, invoice: 'one' }))?.usage).toEqual(COUNTS);
  });
});
