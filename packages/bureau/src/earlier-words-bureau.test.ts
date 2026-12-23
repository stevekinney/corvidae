/**
 * COR-3235: the words written under one run or person that reach another run's request. Each path
 * here carries its people into the run that sends the words, or leaves that run not fully known.
 */
import { createAgent, stopWhen } from '@lostgradient/operative';
import { MemoryStorage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { createTool, createToolbox } from 'armorer';
import { afterEach, describe, expect, it } from 'bun:test';
import { z } from 'zod';

import type { AgentDefinitions } from './agent-catalog.ts';
import { createMemoryAssetStorage } from './assets/storage.ts';
import { CATALOG_RUN_RECOVERY_KEY_PREFIX } from './catalog-run-recovery-record.ts';
import { createBureau } from './create-bureau.ts';
import type { RunContributors } from './run-contributors.ts';
import { waitForTaskState } from './test';
import {
  ALICE,
  BOB,
  type EditorWorld,
  openEditorWorld,
} from './testing/definition-editor-bureau.test-support.ts';
import { CHECK, createCheckValidator, GOAL_BOUNDS } from './testing/goal-fixtures.test-support.ts';

const CHATS = 'bureau-run-contributors:v1:context:';
const UNKNOWN = { known: false } satisfies RunContributors;
const known = (...people: string[]): RunContributors => ({
  known: true,
  people: people.toSorted(),
});

const worlds: Array<Pick<EditorWorld, 'dispose'>> = [];
async function start(...options: Parameters<typeof openEditorWorld>) {
  const world = await openEditorWorld(...options);
  worlds.push(world);
  return world;
}
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.dispose();
});

async function overrideAgent(world: EditorWorld, name: string, by: string) {
  const { hash } = (await world.bureau.agents.overrides.get(name))!;
  await world.bureau.agents.overrides.save(
    name,
    { instructions: `by ${by}` },
    { expectedHash: hash, savedBy: by },
  );
}

/** Who shaped run `runId`, once the engine has run it to its end. */
async function ended(world: EditorWorld, runId: string) {
  await waitUntil(async () => (await world.bureau.durableEngine()!.get(runId)) !== null);
  await world.bureau.durableEngine()!.getHandle(runId).result();
  return {
    run: await world.bureau.contributorsOf(runId),
    chat: await world.bureau.contributorsOfContext(runId),
  };
}

/** A `writer` whose every run waits until {@link release}, and a `helper`. */
function held() {
  const gates: Array<PromiseWithResolvers<void>> = [];
  return {
    agents: {
      writer: createAgent({
        name: 'writer',
        generate: async (context) => {
          if (context.conversation.getMessages().at(-1)?.content === 'wait') {
            const gate = Promise.withResolvers<void>();
            gates.push(gate);
            await gate.promise;
          }
          return { content: 'written', toolCalls: [] };
        },
      }),
      helper: createAgent({
        name: 'helper',
        generate: async (context) => {
          if (context.conversation.getMessages().at(-1)?.content === 'wait') {
            const gate = Promise.withResolvers<void>();
            gates.push(gate);
            await gate.promise;
          }
          return { content: 'helped', toolCalls: [] };
        },
      }),
    },
    gates,
    release: () => {
      for (const gate of gates.splice(0)) gate.resolve();
    },
  };
}

/** A chat of Alice's whose first answer Bob shaped, then a turn of hers held at its model. */
async function chatBobWroteIn(world: EditorWorld, tamper?: (chat: string) => Promise<void>) {
  await overrideAgent(world, 'writer', BOB);
  const first = await world.bureau.tasks.start('writer', 'go', { principal: ALICE });
  await first.result();
  await waitUntil(async () => {
    const session = await world.bureau.contexts.get(first.contextId);
    return session?.metadata['lastRunStatus'] !== 'running';
  });
  await overrideAgent(world, 'writer', ALICE);
  await tamper?.(first.contextId);
  return world.bureau.tasks.start('writer', 'wait', {
    principal: ALICE,
    contextId: first.contextId,
  });
}

async function dispatch(world: EditorWorld, parentRunId: string, input: string) {
  const child = await world.bureau.children.dispatch({
    parentRunId,
    agentName: 'helper',
    input,
    principal: ALICE,
  });
  if (child.outcome !== 'started') throw new Error(JSON.stringify(child));
  return child.child.childRunId;
}

describe('the chat of a run that starts a subagent', () => {
  it('shapes the subagent and the subagent’s own, at every depth', async () => {
    const { agents, gates, release } = held();
    const world = await start({ overrides: { agents } });
    const parent = await chatBobWroteIn(world);
    await waitUntil(() => gates.length === 1);
    const child = await dispatch(world, parent.id, 'wait');
    await waitUntil(() => gates.length === 2);
    const grandchild = await dispatch(world, child, 'go');

    expect(await ended(world, grandchild)).toMatchObject({ run: known(ALICE, BOB) });
    release();
    expect(await ended(world, child)).toEqual({ run: known(ALICE, BOB), chat: known() });
  });

  it('leaves the subagent not fully known when the chat is not', async () => {
    const { agents, gates, release } = held();
    const world = await start({ overrides: { agents } });
    const parent = await chatBobWroteIn(world, async (chat) => {
      await world.storage.delete(`${CHATS}${encodeURIComponent(chat)}`);
    });
    await waitUntil(() => gates.length === 1);
    const child = await dispatch(world, parent.id, 'go');

    expect(await ended(world, child)).toMatchObject({ run: UNKNOWN });
    release();
  });
});

describe('a later attempt of a goal', () => {
  /** A goal of Alice's whose first attempt waits for `edit`, under `policy`. */
  async function goal(
    policy: 'continue' | 'fork-from-baseline',
    before: (world: EditorWorld) => Promise<void>,
    during: (world: EditorWorld) => Promise<void>,
  ) {
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let calls = 0;
    const world = await start({
      overrides: {
        validators: [createCheckValidator()],
        agents: {
          writer: createAgent({
            name: 'writer',
            generate: async () => {
              if (++calls === 1) {
                reached.resolve();
                await release.promise;
              }
              return { content: `attempt ${calls}`, toolCalls: [] };
            },
          }),
        },
      },
    });
    await before(world);
    const created = await world.bureau.goals.create({
      agentName: 'writer',
      prompt: 'work',
      identity: { name: 'goal', version: '1' },
      validator: CHECK,
      bounds: GOAL_BOUNDS,
      retryPolicy: { retryOn: ['validator-fail-retryable'] },
      conversationPolicy:
        policy === 'continue' ? { kind: policy } : { kind: policy, throughRun: 0 },
      principal: ALICE,
    });
    expect(created).toMatchObject({ outcome: 'created' });
    await reached.promise;
    await during(world);
    release.resolve();
    const engine = world.bureau.durableEngine()!;
    let attempts: string[] = [];
    await waitUntil(async () => {
      const listed = await engine.list();
      attempts = listed.items
        .filter((item) => item.type === 'agentRun')
        .map((item) => item.id)
        .toSorted();
      return attempts.length >= 2;
    });
    return ended(world, attempts[1]!);
  }

  it.each(['continue', 'fork-from-baseline'] as const)(
    'holds whoever shaped an earlier one, under %s',
    async (policy) => {
      const second = await goal(
        policy,
        (world) => overrideAgent(world, 'writer', BOB),
        (world) => overrideAgent(world, 'writer', ALICE),
      );
      expect(second).toEqual({ run: known(ALICE, BOB), chat: known() });
    },
  );

  it.each(['continue', 'fork-from-baseline'] as const)(
    'that one person alone shaped holds nobody else, under %s',
    async (policy) => {
      const second = await goal(
        policy,
        async () => {},
        async () => {},
      );
      expect(second).toEqual({ run: known(ALICE), chat: known() });
    },
  );
});

/** A memory storage that reads through `during` as a run's claim lands, before its task exists. */
class ClaimBarrier extends MemoryStorage {
  during: ((runId: string) => Promise<void>) | undefined;

  override async conditionalBatch(...parameters: Parameters<MemoryStorage['conditionalBatch']>) {
    const written = await super.conditionalBatch(...parameters);
    const key = parameters[1].find((operation) =>
      operation.key.startsWith(CATALOG_RUN_RECOVERY_KEY_PREFIX),
    )?.key;
    const during = this.during;
    if (key !== undefined && during !== undefined) {
      this.during = undefined;
      await during(key.slice(CATALOG_RUN_RECOVERY_KEY_PREFIX.length));
    }
    return written;
  }
}

describe('a goal’s attempt', () => {
  async function judged(storage: MemoryStorage = new MemoryStorage()) {
    return start({ storage, overrides: { validators: [createCheckValidator()] } });
  }

  async function attemptOf(world: EditorWorld) {
    await world.bureau.goals.create({
      agentName: 'writer',
      prompt: 'work',
      identity: { name: 'goal', version: '1' },
      validator: CHECK,
      bounds: GOAL_BOUNDS,
      principal: ALICE,
    });
    const runId = await engineRunIdOf(world);
    await world.bureau.durableEngine()!.getHandle(runId).result();
    return runId;
  }

  async function engineRunIdOf(world: EditorWorld) {
    let runId: string | undefined;
    await waitUntil(async () => {
      const listed = await world.bureau.durableEngine()!.list();
      runId = listed.items.find((item) => item.type === 'agentRun')?.id;
      return runId !== undefined;
    });
    return runId!;
  }

  it('is sent no chat’s history, as its claim says before its task exists', async () => {
    const storage = new ClaimBarrier();
    const world = await judged(storage);
    let during: RunContributors | undefined;
    storage.during = async (runId) => {
      during = await world.bureau.contributorsOfContext(runId);
    };

    await attemptOf(world);

    expect(during).toEqual(known());
  });
});

describe('a schedule run by hand', () => {
  async function scheduled(by = ALICE) {
    const world = await start();
    const summary = await world.bureau.schedules.create(
      { agentName: 'writer', input: 'go', spec: '1h', continueChat: true },
      { actor: { principal: by } },
    );
    const press = async (principal?: string) => {
      const fired = await world.bureau.schedules.runNow(
        summary!.id,
        principal === undefined ? {} : { actor: { principal } },
      );
      if (fired?.outcome !== 'started') throw new Error('the run did not start');
      await ended(world, fired.workflowId);
      return {
        run: await world.bureau.contributorsOf(fired.workflowId),
        chat: await world.bureau.contributorsOfContext(fired.workflowId),
      };
    };
    return { world, press };
  }

  it('is shaped by the schedule’s editor and whoever asked', async () => {
    const { press } = await scheduled();
    expect(await press(ALICE)).toEqual({ run: known(ALICE), chat: known(ALICE) });
    expect(await press(BOB)).toEqual({ run: known(ALICE, BOB), chat: known(ALICE, BOB) });
    // What Bob’s run left in the chat is sent with every later run of it.
    expect(await press(ALICE)).toEqual({ run: known(ALICE, BOB), chat: known(ALICE, BOB) });
  });

  it('has no earlier words while its own new chat is not saved yet', async () => {
    const { agents, gates, release } = held();
    const world = await start({ overrides: { agents } });
    const summary = await world.bureau.schedules.create(
      { agentName: 'writer', input: 'wait', spec: '1h' },
      { actor: { principal: ALICE } },
    );
    const fired = await world.bureau.schedules.runNow(summary!.id, {
      actor: { principal: ALICE },
    });
    if (fired?.outcome !== 'started') throw new Error('the run did not start');
    await waitUntil(() => gates.length === 1);

    expect(await world.bureau.contributorsOfContext(fired.workflowId)).toEqual(known());
    release();
    expect(await ended(world, fired.workflowId)).toMatchObject({ run: known(ALICE) });
  });

  it('is not fully known when nobody in particular asked', async () => {
    const { press } = await scheduled();
    expect(await press()).toEqual({ run: UNKNOWN, chat: UNKNOWN });
  });
});

describe('a run with no chat', () => {
  it('has no earlier words only while Bureau can show what started it', async () => {
    const { agents, gates, release } = held();
    const world = await start({ overrides: { agents } });
    const parent = await world.bureau.tasks.start('writer', 'wait', { principal: ALICE });
    await waitUntil(() => gates.length === 1);
    const child = await dispatch(world, parent.id, 'go');
    expect(await ended(world, child)).toMatchObject({ chat: known() });
    release();

    // As a record written before the origin was kept: nothing shows where its words came from.
    const key = `bureau-task:v1:${encodeURIComponent(child)}`;
    const bytes = await world.storage.get(key);
    const { origin: _removed, ...record } = JSON.parse(new TextDecoder().decode(bytes!)) as {
      origin?: unknown;
    };
    await world.storage.put(key, new TextEncoder().encode(JSON.stringify(record)));
    await world.storage.delete(`bureau-catalog-run:${child}`);
    expect(await world.bureau.contributorsOfContext(child)).toEqual(UNKNOWN);
  });
});

describe('whoever decides a review', () => {
  it('has shaped the run and its chat', async () => {
    let generations = 0;
    const charge = createTool({
      name: 'charge-card',
      version: '1.0.0',
      description: 'Charge a payment card',
      input: z.object({ cents: z.number() }),
      execute: async () => 'charged',
    });
    const bureau = await createBureau<AgentDefinitions>({
      id: 'earlier-words-review',
      assets: { storage: createMemoryAssetStorage() },
      storage: new MemoryStorage(),
      durable: false,
      onDiagnostic: () => {},
      agents: {
        default: createAgent({
          generate: async () =>
            ++generations === 1
              ? {
                  content: '',
                  toolCalls: [{ id: 'call-1', name: 'charge-card', arguments: { cents: 1 } }],
                }
              : { content: 'done', toolCalls: [] },
          toolbox: createToolbox([charge], {
            approvalSecret: 'earlier-words',
            policy: {
              beforeExecute: () => ({
                allow: false,
                status: 'needs_approval',
                reason: 'Approval required',
                action: { message: 'Approve' },
              }),
            },
          }),
          stopWhen: stopWhen.some(stopWhen.pendingApproval(), stopWhen.noToolCalls()),
        }),
      },
    });
    worlds.push({ dispose: () => bureau.dispose() });
    const task = await bureau.tasks.start('default', 'go', { principal: ALICE });
    await waitForTaskState(bureau, task.id);
    await waitUntil(() => bureau.reviews.list().length === 1);
    const [review] = bureau.reviews.list();
    expect(await bureau.contributorsOf(task.id)).toEqual(known(ALICE));
    await bureau.reviews.resolve({
      id: review!.id,
      decision: 'deny',
      reason: 'Bob’s words',
      principal: BOB,
    });

    expect(await bureau.contributorsOf(task.id)).toEqual(known(ALICE, BOB));
    expect(await bureau.contributorsOfContext(task.id)).toEqual(known(ALICE, BOB));
  });
});
