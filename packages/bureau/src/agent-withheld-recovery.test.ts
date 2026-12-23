/**
 * COR-3235: work a person set up while an agent was on a model they may use, once it is on one they
 * are refused. A recovered run, a recovered child, a scheduled fire and a model switch each find
 * what they would for an agent that is not there, and the holder's own work goes on.
 */
import {
  createAgent,
  type GenerateFunction,
  withBackendDescriptors,
} from '@lostgradient/operative';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, test } from 'bun:test';

import type { AgentDefinitions } from './agent-catalog.ts';
import { createSqliteStorageFixture } from './test/storage-fixtures';
import { waitForTaskState } from './test';
import { startTaskFrom } from './test/task-start-request.ts';
import { startFileBureau } from './testing/agent-file-bureau.test-support.ts';
import { agentFileText, KNOWN_MODEL } from './testing/agent-file-fixtures.test-support.ts';
import { createVendorCatalog } from './testing/vendor-catalog.test-support.ts';

const openai = createVendorCatalog().descriptors.find((row) => row.provider === 'openai')!;
const hides = (row: { readonly provider: string }) => row.provider === 'openai';
const PLAN = `openai/${openai.model}`;

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

const answering: GenerateFunction = async () => ({ content: 'done', toolCalls: [] });
const hanging: GenerateFunction = () => new Promise<never>(() => {});

/**
 * Two Bureaus on one store. The first starts the work and never ends it, on an agent `bob` may use.
 * The second finds `coded` on a model `bob` is refused, and no agent called `gone` at all.
 */
async function moved() {
  const database = createSqliteStorageFixture();
  cleanups.push(() => database.dispose());
  const open = async (agents: AgentDefinitions, refused: boolean) => {
    const harness = await startFileBureau({
      agents,
      overrides: {
        id: 'moved-onto-the-plan',
        storage: database.open(),
        durable: true,
        durableOwnership: { ownership: 'none' },
        maintenance: 'manual',
        onDiagnostic: () => undefined,
        hiddenModelsOfOwner: async (owner) => (refused && owner === 'bob' ? hides : undefined),
      },
    });
    cleanups.push(() => harness.dispose());
    return harness.bureau;
  };
  // A function of its own: naming a function's models marks the function, which others share.
  const coded = (generate: GenerateFunction) =>
    createAgent({
      name: 'coded',
      generate: withBackendDescriptors((context) => generate(context), [openai]),
    });
  const waiting = createAgent({ name: 'waiting', generate: hanging });
  const before = await open(
    { coded: coded(hanging), gone: createAgent({ name: 'gone', generate: hanging }), waiting },
    false,
  );
  return { before, after: () => open({ coded: coded(answering), waiting }, true) };
}

type Bureau = Awaited<ReturnType<typeof moved>>['before'];

/** What a run's durable workflow ended as, without the run's and the agent's names. */
async function ended(bureau: Bureau, runId: string, agent: string) {
  let state: { status: string; error?: unknown } | undefined;
  await waitUntil(async () => {
    state = (await bureau.tasks.workflow(runId)) ?? undefined;
    return state !== undefined && state.status !== 'running' && state.status !== 'pending';
  });
  return JSON.stringify([state!.status, state!.error ?? null])
    .replaceAll(runId, 'RUN')
    .replaceAll(new RegExp(`\\b${agent}\\b`, 'gu'), 'AGENT');
}

describe('work set up before an agent went onto a model its owner is refused', () => {
  test('a recovered run and a recovered child end as they would for an agent that is gone', async () => {
    const { before, after } = await moved();
    const runs = new Map<string, string>();
    const children = new Map<string, string>();
    for (const agent of ['coded', 'gone'] as const) {
      const run = await before.tasks.start(agent, 'Go.', { principal: 'bob' });
      runs.set(agent, run.id);
      const parent = await before.tasks.start('waiting', 'Go.', { principal: 'bob' });
      const dispatched = await before.children.dispatch({
        parentRunId: parent.id,
        agentName: agent,
        input: 'work',
        principal: 'bob',
      });
      if (dispatched.outcome !== 'started') throw new Error(dispatched.outcome);
      children.set(agent, dispatched.child.childRunId);
    }
    const held = await before.tasks.start('coded', 'Go.', { principal: 'alice' });
    for (const runId of [...runs.values(), ...children.values(), held.id])
      await waitUntil(async () => {
        const state = await before.tasks.workflow(runId);
        return state?.status === 'running';
      });

    const restarted = await after();
    await restarted.recovery();

    for (const set of [runs, children]) {
      const withheld = await ended(restarted, set.get('coded')!, 'coded');
      expect(withheld).toBe(await ended(restarted, set.get('gone')!, 'gone'));
      expect(withheld).toContain('failed');
    }
    expect(await ended(restarted, held.id, 'coded')).toContain('completed');
  });

  test('a scheduled fire ends as it would for an agent that is gone', async () => {
    const { before, after } = await moved();
    const schedules = new Map<string, string>();
    for (const [name, agentName, principal] of [
      ['coded', 'coded', 'bob'],
      ['gone', 'gone', 'bob'],
      ['held', 'coded', 'alice'],
    ] as const) {
      const created = await before.schedules.create({
        agentName,
        principal,
        spec: '1d',
        input: 'Go.',
      });
      schedules.set(name, created!.id);
    }
    const restarted = await after();
    await restarted.recovery();

    const fired = async (name: string, agent: string) => {
      const run = await restarted.schedules.runNow(schedules.get(name)!);
      if (run === undefined || !('workflowId' in run)) throw new Error('nothing fired');
      const end = await ended(restarted, run.workflowId, agent);
      return end.replaceAll(schedules.get(name)!, 'SCHEDULE');
    };

    const withheld = await fired('coded', 'coded');
    expect(withheld).toBe(await fired('gone', 'gone'));
    expect(withheld).toContain('missing-agent');
    expect(await fired('held', 'coded')).toContain('completed');
  });
});

test('a schedule is not made or changed for a person to run an agent they are refused', async () => {
  const { after } = await moved();
  const restarted = await after();
  const create = (agentName: 'coded' | 'gone' | 'waiting', principal?: string) =>
    restarted.schedules.create({
      agentName,
      spec: '1d',
      input: 'Go.',
      ...(principal === undefined ? {} : { principal }),
    });
  const refused = async (work: Promise<unknown>, agent: string) =>
    ((await rejectionOf(work)) as Error).message.replaceAll(agent, 'AGENT');

  const unknown = await refused(create('gone', 'bob'), 'gone');
  expect(await refused(create('coded', 'bob'), 'coded')).toBe(unknown);
  const own = await create('waiting', 'bob');
  expect(
    await refused(restarted.schedules.update(own!.id, { spec: '1d', agentName: 'coded' }), 'coded'),
  ).toBe(unknown);
  // The holder's, and one naming nobody, which is the deployment's own.
  expect(await create('coded', 'alice')).toBeDefined();
  expect(await create('coded')).toBeDefined();
});

test('a recovered run of an agent file goes on from the definition it recorded', async () => {
  const database = createSqliteStorageFixture();
  cleanups.push(() => database.dispose());
  const open = async (refused: boolean, directory?: string) => {
    const harness = await startFileBureau({
      ...(directory === undefined ? {} : { directory }),
      scripts: { 'claude-opus-5-5': () => (refused ? 'done' : new Promise<never>(() => {})) },
      overrides: {
        id: 'moved-file',
        storage: database.open(),
        durable: true,
        durableOwnership: { ownership: 'none' },
        maintenance: 'manual',
        onDiagnostic: () => undefined,
        hiddenModelsOfOwner: async (owner) => (refused && owner === 'bob' ? hides : undefined),
      },
    });
    cleanups.push(() => harness.dispose());
    return harness;
  };
  const before = await open(false);
  const runs = new Map<string, string>();
  for (const agent of ['filed', 'control']) {
    await before.put(`${agent}.md`, agentFileText({ name: 'Same', model: KNOWN_MODEL }));
    await before.bureau.agents.refresh();
    const run = await before.bureau.tasks.start(agent, 'Go.', { principal: 'bob' });
    runs.set(agent, run.id);
    await waitUntil(async () => {
      const state = await before.bureau.tasks.workflow(run.id);
      return state?.status === 'running';
    });
  }
  await before.put('filed.md', agentFileText({ name: 'Same', model: PLAN }));
  await before.put('control.md', agentFileText({ name: 'Same', model: 'openai/no-such-model' }));

  const { bureau } = await open(true, before.directory);
  await bureau.agents.refresh();
  await bureau.recovery();

  const withheld = await ended(bureau, runs.get('filed')!, 'filed');
  expect(withheld).toBe(await ended(bureau, runs.get('control')!, 'control'));
  expect(withheld).toContain('completed');
});

test('a branch carries a chat’s model as for an agent on an unknown model', async () => {
  let moved = false;
  const chosen = { provider: 'anthropic', model: 'claude-opus-5' };
  const harness = await startFileBureau({
    scripts: { [openai.model]: () => 'done' },
    overrides: {
      id: 'moved-branch',
      hiddenModelsOfOwner: async (owner) => (moved && owner === 'bob' ? hides : undefined),
    },
  });
  cleanups.push(() => harness.dispose());
  const contexts = new Map<string, string>();
  for (const agent of ['filed', 'control']) {
    await harness.put(
      `${agent}.md`,
      agentFileText({
        name: 'Same',
        model: KNOWN_MODEL,
        models: `[${KNOWN_MODEL}, ${chosen.provider}/${chosen.model}]`,
      }),
    );
    await harness.bureau.agents.refresh();
    const run = await startTaskFrom(harness.bureau, {
      input: 'go',
      agentName: agent,
      principal: 'bob',
    });
    await waitForTaskState(harness.bureau, run.id);
    await harness.bureau.contexts.steer(run.contextId, {
      id: `${agent}-switch`,
      principal: 'bob',
      requestedValue: { target: 'model', override: chosen.model, provider: chosen.provider },
    });
    contexts.set(agent, run.contextId);
  }
  moved = true;
  for (const [agent, model] of [
    ['filed', PLAN],
    ['control', 'openai/no-such-model'],
  ]) {
    await harness.put(
      `${agent}.md`,
      agentFileText({ name: 'Same', model: model!, models: `[${model}]` }),
    );
  }
  await harness.bureau.agents.refresh();
  const carried: string[] = [];
  for (const [agent, contextId] of contexts) {
    const branch = await harness.bureau.contexts.fork(contextId, {
      owner: 'bob',
      commandId: `${agent}-branch`,
      throughMessageId: null,
    });
    carried.push(branch.carriedOverride!.outcome);
  }

  expect(carried[0]).toBe(carried[1]);
  expect(carried[0]).toBe('accepted');
});

describe('a switch of the model of a chat whose agent went onto a model its reader is refused', () => {
  const CATALOG = createVendorCatalog().descriptors.map((row) =>
    row.model === 'claude-opus-5' ? { ...row, pricing: undefined } : row,
  );
  const UNPRICED = { provider: 'anthropic', model: 'claude-opus-5' };
  const PRICED = { provider: 'anthropic', model: 'claude-opus-5-5' };

  async function chat(file: (model: string) => string) {
    const harness = await startFileBureau({
      scripts: { [openai.model]: () => 'done' },
      overrides: { id: 'moved-switch', models: { catalog: CATALOG } },
    });
    cleanups.push(() => harness.dispose());
    const contexts = new Map<string, string>();
    for (const agent of ['filed', 'control']) {
      await harness.put(`${agent}.md`, file(PLAN));
      await harness.bureau.agents.refresh();
      const run = await startTaskFrom(harness.bureau, {
        input: 'go',
        agentName: agent,
        principal: 'bob',
      });
      await waitForTaskState(harness.bureau, run.id);
      contexts.set(agent, run.contextId);
    }
    // The control's file goes on to a model the deployment does not have.
    await harness.put('control.md', file('openai/no-such-model'));
    await harness.bureau.agents.refresh();
    return { harness, contexts };
  }

  const switched = async (
    bureau: Bureau,
    contextId: string,
    choice: { provider: string; model: string },
  ) => {
    const request = {
      id: `${contextId}-switch`,
      principal: 'bob',
      hiddenModels: hides,
      requestedValue: { target: 'model' as const, override: choice.model, ...choice },
    };
    const outcome = await bureau.contexts.steer(contextId, request).catch((error: unknown) => ({
      outcome: (error as Error).message,
    }));
    return 'failure' in outcome ? outcome.failure.reason : outcome.outcome;
  };

  test('to a model with no price is answered as for an agent on an unknown model', async () => {
    const { harness, contexts } = await chat((model) =>
      agentFileText({ model, limits: '{ cost: { run: 5 } }' }),
    );

    const withheld = await switched(harness.bureau, contexts.get('filed')!, UNPRICED);

    expect(withheld).toBe(await switched(harness.bureau, contexts.get('control')!, UNPRICED));
    expect(withheld).toBe('accepted');
  });

  test('to a model outside its list is answered as for an agent on an unknown model', async () => {
    const { harness, contexts } = await chat((model) =>
      agentFileText({ model, models: `[${model}]` }),
    );

    const withheld = await switched(harness.bureau, contexts.get('filed')!, PRICED);

    expect(withheld).toBe(await switched(harness.bureau, contexts.get('control')!, PRICED));
    expect(withheld).toBe('accepted');
  });
});
