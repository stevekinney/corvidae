/**
 * COR-3422 — what changes a run that is already recorded, or starts one from something that can
 * name its people: each is recorded through the real tool, operation or method, or leaves the run
 * not fully known.
 */
import { createManualRuntimeServices } from '@lostgradient/lifecycle';
import { definePlugin, type PluginHost } from '@lostgradient/interborough-plugin';
import { createAgent } from '@lostgradient/operative';
import { MemoryStorage } from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { createTool } from 'armorer';
import { afterEach, describe, expect, it } from 'bun:test';
import { z } from 'zod';

import type { AgentDefinitions } from './agent-catalog.ts';
import type { Bureau } from './bureau-types/facade.ts';
import { createMemoryAssetStorage } from './assets/storage.ts';
import { createBureau } from './create-bureau.ts';
import { createBureauHandler } from './http/create-bureau-handler.ts';
import { authentication, rpc } from './http/management/management-fixtures.test-support.ts';
import {
  ownerRpc,
  serveWorkflows,
  type ServeOptions,
} from './http/management/workflows-fixtures.test-support.ts';
import { workspaceAdministratorDirectory } from './http/workspace-privacy-fixtures.test-support.ts';
import type { RunContributors } from './run-contributors.ts';
import {
  agentDefinition,
  ALICE,
  BOB,
  openEditorWorld,
  workflowDefinition,
} from './testing/definition-editor-bureau.test-support.ts';
import { createVendorCatalog } from './testing/vendor-catalog.test-support.ts';
import { startWorkflowToolsBureau } from './testing/workflow-tools-bureau.test-support.ts';

const CAROL = 'api-key:carol';
const DAVE = 'api-key:dave';
const RECORDS = 'bureau-run-contributors:v1:';
const UNKNOWN = { known: false } satisfies RunContributors;
const known = (...people: string[]): RunContributors => ({
  known: true,
  people: people.toSorted(),
});

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

async function start(...options: Parameters<typeof openEditorWorld>) {
  const world = await openEditorWorld(...options);
  cleanups.push(() => world.dispose());
  return world;
}

/** The record of `runId` as stored, or `null`. */
async function storedRecord(storage: MemoryStorage, runId: string) {
  const bytes = await storage.get(`${RECORDS}${encodeURIComponent(runId)}`);
  return bytes === null ? null : new TextDecoder().decode(bytes);
}

async function answerOnceEnded(bureau: Bureau<AgentDefinitions>, runId: string) {
  await bureau.durableEngine()!.getHandle(runId).result();
  return bureau.contributorsOf(runId);
}

async function waitsFor(bureau: Bureau<AgentDefinitions>, runId: string, signal: string) {
  await waitUntil(async () => {
    const state = await bureau.durableEngine()!.get(runId);
    return state?.waitingForSignals?.includes(signal) === true;
  });
}

/** `waiter`, saved by `BOB`, which waits for `go`; `starter` starts on the same signal. */
async function saveWaiter(bureau: Bureau<AgentDefinitions>) {
  await bureau.workflows!.create(
    'waiter',
    {
      ...workflowDefinition('waiter'),
      trigger: { kind: 'manual' as const },
      steps: [{ kind: 'await-signal', signal: 'go' }],
    },
    { actor: BOB },
  );
}

async function saveStarter(bureau: Bureau<AgentDefinitions>, agentName = 'writer') {
  await bureau.workflows!.create(
    'starter',
    {
      ...workflowDefinition('starter', 'Write the digest', agentName),
      trigger: { kind: 'signal' as const, name: 'go' },
    },
    { actor: BOB },
  );
}

/** The deployment's own owner names no person, so it adds nobody. */
async function startWaiter(bureau: Bureau<AgentDefinitions>, owner = 'anonymous:local') {
  const { runId } = await bureau.workflows!.start('waiter', {
    owner,
    origin: { kind: 'person', principal: owner, surface: 'api' },
  });
  await waitsFor(bureau, runId, 'go');
  return runId;
}

describe('a signal an agent’s tool sends', () => {
  async function tooled() {
    const harness = await startWorkflowToolsBureau();
    cleanups.push(() => harness.dispose());
    const tools = ['bureau:workflows-signal', 'bureau:workflows-start'];
    await harness.bureau.agents.create(
      'caller',
      {
        ...agentDefinition('Call.\n'),
        tools,
        approvals: Object.fromEntries(tools.map((tool) => [tool, 'never' as const])),
      },
      { savedBy: CAROL },
    );
    return harness;
  }

  it('carries the calling run’s people to what it starts and what it reaches', async () => {
    const harness = await tooled();
    const { bureau } = harness;
    await saveWaiter(bureau);
    await saveStarter(bureau, 'anchor');
    // Without a workspace only the deployment owner's runs may use the workflow tools, so both the
    // calling run and the instance it reaches are that owner's.
    const waiting = await startWaiter(bureau);
    const called = await harness.callTool(
      'bureau__workflows-signal',
      { name: 'go' },
      { agent: 'caller' },
    );
    const { started, delivered } = called.result as { started: string[]; delivered: string[] };
    expect(delivered).toEqual([waiting]);
    expect(await answerOnceEnded(bureau, waiting)).toEqual(known(BOB, CAROL));
    expect(await answerOnceEnded(bureau, started[0]!)).toEqual(known(BOB, CAROL));
  });

  it('through the start tool carries them too', async () => {
    const harness = await tooled();
    const { bureau } = harness;
    await saveStarter(bureau, 'anchor');
    const called = await harness.callTool(
      'bureau__workflows-start',
      { id: 'starter' },
      { agent: 'caller' },
    );
    const { runId } = called.result as { runId: string };
    expect(await answerOnceEnded(bureau, runId)).toEqual(known(BOB, CAROL));
  });
});

describe('a signal sent by a method', () => {
  it('adds a sender who can be named before the instance reads it', async () => {
    const world = await start();
    await saveWaiter(world.bureau);
    const waiting = await startWaiter(world.bureau, ALICE);
    await world.bureau.workflows!.signal('go', null, { sender: DAVE });
    expect(await answerOnceEnded(world.bureau, waiting)).toEqual(known(ALICE, BOB, DAVE));
  });

  it('leaves the instance not fully known when nobody is named, and still delivers', async () => {
    const world = await start();
    await saveWaiter(world.bureau);
    const waiting = await startWaiter(world.bureau, ALICE);
    const { delivered } = await world.bureau.workflows!.signal('go', null);
    expect(delivered).toEqual([waiting]);
    expect(await answerOnceEnded(world.bureau, waiting)).toEqual(UNKNOWN);
  });

  it('is delivered when the sender cannot be written, and reads as not fully known', async () => {
    const world = await start();
    await saveWaiter(world.bureau);
    const waiting = await startWaiter(world.bureau, ALICE);
    const batch = world.storage.conditionalBatch.bind(world.storage);
    world.storage.conditionalBatch = async (...parameters) => {
      if (parameters[1].some(({ key }) => key.startsWith(RECORDS))) throw new Error('full');
      return batch(...parameters);
    };
    const { delivered } = await world.bureau.workflows!.signal('go', null, { sender: DAVE });
    expect(delivered).toEqual([waiting]);
    expect(await answerOnceEnded(world.bureau, waiting)).toEqual(UNKNOWN);
  });
});

describe('the signal operation', () => {
  async function served(options: ServeOptions = {}) {
    const harness = await serveWorkflows(cleanups, options);
    await saveWaiter(harness.bureau);
    await saveStarter(harness.bureau);
    return harness;
  }

  it('records an authenticated caller without making them the owner of anything', async () => {
    const { bureau, keyed } = await served();
    const waiting = await startWaiter(bureau, ALICE);
    const before = await bureau.durableEngine()!.get(waiting);
    const answer = await rpc(keyed, 'bureau.workflows.signal', { name: 'go' }, 'operator-key');
    const started = answer.result?.['started'] as string[];
    expect(answer.result?.['delivered']).toEqual([waiting]);
    const operator = 'api-key:operator';
    expect(await answerOnceEnded(bureau, waiting)).toEqual(known(ALICE, BOB, operator));
    expect(await answerOnceEnded(bureau, started[0]!)).toEqual(known(BOB, operator));
    // Who owns what a signal starts is as it was: the recorded sender is not made its owner.
    const startedRun = await bureau.workflows!.getRun(started[0]!);
    expect(startedRun?.trigger).not.toHaveProperty('origin');
    const after = await bureau.durableEngine()!.get(waiting);
    expect(after?.tags).toEqual(before?.tags);
  });

  it('records the caller of a workspace Bureau too', async () => {
    const { bureau, keyed } = await served({ workspace: workspaceAdministratorDirectory() });
    const answered = await rpc(keyed, 'bureau.workflows.signal', { name: 'go' }, 'alice-key');
    const started = answered.result?.['started'] as string[];
    expect(await answerOnceEnded(bureau, started[0]!)).toEqual(known(ALICE, BOB));
  });

  it('is not fully known for what a caller it cannot name reaches', async () => {
    const { bureau, owner } = await served();
    const waiting = await startWaiter(bureau, ALICE);
    const answer = await ownerRpc(owner, 'bureau.workflows.signal', { name: 'go' });
    expect(answer.result?.['delivered']).toEqual([waiting]);
    expect(await answerOnceEnded(bureau, waiting)).toEqual(UNKNOWN);
  });
});

describe('a signal to a session’s run', () => {
  /** A `writer` held mid-step, so what is sent to its run arrives while it runs. */
  function held() {
    const release = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    const writer = createAgent({
      name: 'writer',
      generate: async () => {
        reached.resolve();
        await release.promise;
        return { content: 'written', toolCalls: [] };
      },
    });
    return { writer, release, reached };
  }

  it('outside a review decision names nobody, so the run is not fully known', async () => {
    const { writer, release, reached } = held();
    const world = await start({ overrides: { agents: { writer } } });
    const task = await world.bureau.tasks.start('writer', 'go', { principal: ALICE });
    await reached.promise;
    expect(await world.bureau.contributorsOf(task.id)).toEqual(known(ALICE));
    await world.bureau.contexts.signal(task.contextId, 'anything', null);
    expect(await world.bureau.contributorsOf(task.id)).toEqual(UNKNOWN);
    release.resolve();
    await task.result();
  });

  it('as input adds its sender to the run that takes it', async () => {
    const release = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    let steps = 0;
    const writer = createAgent({
      name: 'writer',
      tools: {
        noop: createTool({
          name: 'noop',
          description: 'Does nothing',
          input: z.object({}),
          execute: async () => 'ok',
        }),
      },
      generate: async () => {
        if (++steps > 1) return { content: 'written', toolCalls: [] };
        reached.resolve();
        await release.promise;
        return { content: '', toolCalls: [{ name: 'noop', arguments: {} }] };
      },
    });
    const world = await start({ overrides: { agents: { writer } } });
    const task = await world.bureau.tasks.start('writer', 'go', { principal: ALICE });
    await reached.promise;
    // The run as though somebody else had started it, so that the sender is new to it.
    await world.storage.put(
      `${RECORDS}${task.id}`,
      new TextEncoder().encode(
        `{"version":1,"state":"complete","people":["${BOB}"],"generation":0}`,
      ),
    );
    const sent = await world.bureau.contexts.input(task.contextId, {
      principal: ALICE,
      deliveryMode: 'steer',
      payload: 'also this',
    });
    expect(sent.outcome).toBe('admitted');
    release.resolve();
    await task.result();
    expect(await world.bureau.contributorsOf(task.id)).toEqual(known(ALICE, BOB));
  });
});

describe('a regenerated answer', () => {
  it('adds who asked for it, and who saved the agent that gives it, to its run', async () => {
    const world = await start();
    const task = await world.bureau.tasks.start('writer', 'go', { principal: ALICE });
    await task.result();
    const { hash } = (await world.bureau.agents.overrides.get('writer'))!;
    await world.bureau.agents.overrides.save(
      'writer',
      { instructions: 'Again.' },
      { expectedHash: hash, savedBy: CAROL },
    );
    const session = await world.bureau.contexts.get(task.contextId);
    const answer = session!.conversationHistory.ids.at(-1)!;
    await world.bureau.contexts.regenerate(task.contextId, {
      owner: ALICE,
      commandId: 'again',
      messageId: answer,
    });
    expect(await world.bureau.contributorsOf(task.id)).toEqual(known(ALICE, CAROL));
  });
});

describe('a branch of a chat', () => {
  it('changes nothing about the run it was taken from, and its own runs record their own', async () => {
    const world = await start();
    const task = await world.bureau.tasks.start('writer', 'go', { principal: ALICE });
    await task.result();
    const before = await storedRecord(world.storage, task.id);
    const branch = await world.bureau.contexts.fork(task.contextId, {
      owner: ALICE,
      commandId: 'branch',
      throughMessageId: null,
    });
    expect(await storedRecord(world.storage, task.id)).toBe(before);
    const next = await world.bureau.tasks.start('writer', 'go', {
      principal: ALICE,
      contextId: branch.contextId,
    });
    await next.result();
    expect(await world.bureau.contributorsOf(next.id)).toEqual(known(ALICE));
  });
});

describe('a goal', () => {
  const request = {
    agentName: 'writer',
    prompt: 'Go.',
    identity: { name: 'goal', version: '1' },
    validator: { name: 'twice', version: '1' },
    bounds: { maximumAttempts: 2, maximumTotalSteps: 10 },
    retryPolicy: { retryOn: ['validator-fail-retryable' as const] },
  };

  /** A goals Bureau whose first attempt waits, and whose validator passes only the second. */
  async function goals() {
    const release = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    let calls = 0;
    let checks = 0;
    const held: { host?: PluginHost } = {};
    const bureau = await createBureau<AgentDefinitions>({
      id: 'contributors-goals',
      agents: {
        writer: createAgent({
          name: 'writer',
          generate: async () => {
            if (++calls === 1) {
              reached.resolve();
              await release.promise;
            }
            return { content: 'done', toolCalls: [] };
          },
        }),
      },
      assets: { storage: createMemoryAssetStorage() },
      storage: new MemoryStorage(),
      durable: true,
      onDiagnostic: () => {},
      validators: [
        {
          identity: { name: 'twice', version: '1' },
          determinism: 'deterministic',
          validate: async () =>
            ++checks === 1
              ? { kind: 'fail', evidence: [], feedback: 'again', retryable: true }
              : { kind: 'pass', evidence: [] },
        },
      ],
      plugins: [
        {
          descriptor: definePlugin({
            name: 'p',
            version: '1.0.0',
            description: 'Creates goals.',
            setup: async ({ host }) => {
              held.host = host;
              return {};
            },
          }),
          source: 'package',
          location: '@example/p',
        },
      ],
    });
    cleanups.push(() => bureau.dispose());
    await bureau.plugins.ready();
    /** Who shaped each attempt, once `count` of them have ended. */
    const attempts = async (count: number) => {
      const engine = bureau.durableEngine()!;
      let ids: string[] = [];
      await waitUntil(async () => {
        const listed = await engine.list();
        ids = listed.items.filter((item) => item.type === 'agentRun').map((item) => item.id);
        return ids.length >= count;
      });
      await Promise.all(ids.map((id) => engine.getHandle(id).result()));
      return Promise.all(ids.map((id) => bureau.contributorsOf(id)));
    };
    return { bureau, held, release, reached, attempts };
  }

  it('a plugin creates is not fully known', async () => {
    const { held, release, attempts } = await goals();
    release.resolve();
    await held.host!.goals.create({ ...request, goalRunId: 'from-plugin' });
    expect(await attempts(2)).toEqual([UNKNOWN, UNKNOWN]);
  });

  it('whose prompt another person changes holds them for the attempts after', async () => {
    const { bureau, release, reached, attempts } = await goals();
    const handler = createBureauHandler(bureau, { authentication });
    await bureau.goals.create({ ...request, goalRunId: 'mine', principal: ALICE });
    await reached.promise;
    const goal = await bureau.goals.get('mine');
    const updated = await rpc(
      handler,
      'bureau.goals.update',
      { goalRunId: 'mine', expectedRevision: goal!.revision, prompt: 'Something else.' },
      'goals-writer-key',
    );
    expect(updated.error).toBeUndefined();
    release.resolve();
    expect(await attempts(2)).toContainEqual(known(ALICE, 'api-key:goals-writer'));
  });
});

describe('a host’s own workflow identifiers', () => {
  /** A Bureau that names its instances from `names`, and `digest` saved by `BOB`. */
  async function named(names: string[]) {
    const storage = new MemoryStorage();
    const world = await start({
      storage,
      overrides: { generateWorkflowId: () => names.shift() ?? crypto.randomUUID() },
    });
    await saveWaiter(world.bureau);
    return { world, storage };
  }

  it('are used for a start, once', async () => {
    const names = ['mine', 'spare'];
    const { world } = await named(names);
    const { runId } = await world.bureau.workflows!.start('waiter', { owner: ALICE });
    expect(runId).toBe('mine');
    expect(names).toEqual(['spare']);
    expect(await world.bureau.contributorsOf(runId)).toEqual(known(ALICE, BOB));
  });

  it('answering one an instance holds leaves that instance’s record as it was', async () => {
    const { world, storage } = await named(['mine', 'mine']);
    await startWaiter(world.bureau, ALICE);
    const before = await storedRecord(storage, 'mine');
    const refusal = await rejectionOf(world.bureau.workflows!.start('waiter', { owner: DAVE }));
    expect(String(refusal)).toContain('already exists');
    expect(await storedRecord(storage, 'mine')).toBe(before);
  });

  it('whose start the engine refuses leaves no record', async () => {
    const { world, storage } = await named(['refused']);
    const engine = world.bureau.durableEngine()!;
    engine.start = async () => {
      throw new Error('refused');
    };
    const refusal = await rejectionOf(world.bureau.workflows!.start('waiter', { owner: ALICE }));
    expect(String(refusal)).toContain('refused');
    expect(await storedRecord(storage, 'refused')).toBeNull();
  });

  it('answering one a record was left under is not fully known', async () => {
    const { world, storage } = await named(['mine']);
    await storage.put(
      `${RECORDS}mine`,
      new TextEncoder().encode(
        `{"version":1,"state":"complete","people":["${CAROL}"],"generation":0,"instance":1}`,
      ),
    );
    await startWaiter(world.bureau, ALICE);
    expect(await world.bureau.contributorsOf('mine')).toEqual(UNKNOWN);
  });
});

describe('a fire whose editors cannot be read', () => {
  it('still runs and registers its review, and is not fully known', async () => {
    const storage = new MemoryStorage();
    let broken = false;
    const read = storage.get.bind(storage);
    storage.get = async (key) => {
      if (broken && key.startsWith('bureau-definition-editor:')) throw new Error('unreadable');
      return read(key);
    };
    const world = await start({
      storage,
      overrides: {
        agentApprovalSecret: 'contributors-secret',
        models: {
          catalog: createVendorCatalog().descriptors,
          generate: () => async () => ({
            content: '',
            toolCalls: [
              { name: 'bureau__child-runs-dispatch', arguments: { agent: 'writer', input: 'x' } },
            ],
          }),
        },
      },
    });
    await world.bureau.agents.create(
      'asker',
      { ...agentDefinition(), tools: ['bureau:child-runs-dispatch'], children: ['writer'] },
      { savedBy: CAROL },
    );
    const summary = await world.bureau.schedules.create(
      { agentName: 'asker', input: 'check in', spec: '1h' },
      { actor: { principal: BOB } },
    );
    broken = true;
    await world.bureau.maintain(summary!.nextFireAt!);
    await waitUntil(() => world.bureau.reviews.list().length === 1);
    const [review] = world.bureau.reviews.list();
    expect(await world.bureau.contributorsOf(review!.runId)).toEqual(UNKNOWN);
  });
});

describe('a step’s agent that signals its own instance from a parallel branch', () => {
  /** `both` waits for `go` in one branch, while the agent of the other sends it. */
  async function both(never: boolean) {
    const storage = new MemoryStorage();
    const read = storage.get.bind(storage);
    let held = false;
    const reading = Promise.withResolvers<void>();
    // The editors of the step's agent are read late, or never.
    storage.get = async (key) => {
      if (held && key.startsWith('bureau-definition-editor:') && key.includes('signaller')) {
        await reading.promise;
      }
      return read(key);
    };
    let called = false;
    const world = await start({
      storage,
      overrides: {
        agentApprovalSecret: 'contributors-secret',
        models: {
          catalog: createVendorCatalog().descriptors,
          generate: () => async () => {
            if (called) return { content: 'done', toolCalls: [] };
            called = true;
            return {
              content: '',
              toolCalls: [{ name: 'bureau__workflows-signal', arguments: { name: 'go' } }],
            };
          },
        },
      },
    });
    cleanups.push(async () => reading.resolve());
    await world.bureau.agents.create(
      'signaller',
      {
        ...agentDefinition('Signal.\n'),
        tools: ['bureau:workflows-signal'],
        approvals: { 'bureau:workflows-signal': 'never' },
      },
      { savedBy: CAROL },
    );
    const definition = workflowDefinition('both', 'Signal it', 'signaller');
    await world.bureau.workflows!.create(
      'both',
      {
        ...definition,
        trigger: { kind: 'manual' as const },
        steps: [
          {
            kind: 'parallel',
            branches: { a: [{ kind: 'await-signal', signal: 'go' }], b: definition.steps },
          },
        ],
      },
      { actor: BOB },
    );
    held = never;
    const { runId } = await world.bureau.workflows!.start('both', {
      owner: 'anonymous:local',
      origin: { kind: 'person', principal: 'anonymous:local', surface: 'api' },
    });
    await world.bureau.durableEngine()!.getHandle(runId).result();
    return world.bureau.contributorsOf(runId);
  }

  it('lets the run end, naming everyone or nobody', async () => {
    // Which of the two depends on whether the step's record is written when its agent signals.
    expect([UNKNOWN, known(BOB, CAROL)]).toContainEqual(await both(false));
  });

  it('lets the run end when the step’s own record is never made, and names nobody', async () => {
    expect(await both(true)).toEqual(UNKNOWN);
  });
});

describe('a signal whose sender is slow to record', () => {
  /** Two waits for `go`, with `between` between them; the first sender's write is held. */
  async function gates(between: 'nothing' | 'an agent') {
    const release = Promise.withResolvers<void>();
    const asked = Promise.withResolvers<void>();
    const writer = createAgent({
      name: 'writer',
      generate: async () => {
        asked.resolve();
        await release.promise;
        return { content: 'written', toolCalls: [] };
      },
    });
    const storage = new MemoryStorage();
    const world = await start({ storage, overrides: { agents: { writer } } });
    const gate = { kind: 'await-signal', signal: 'go' };
    await world.bureau.workflows!.create(
      'gated',
      {
        ...workflowDefinition('gated'),
        trigger: { kind: 'manual' as const },
        steps: [gate, ...(between === 'an agent' ? workflowDefinition('gated').steps : []), gate],
      },
      { actor: BOB },
    );
    const { runId } = await world.bureau.workflows!.start('gated', { owner: ALICE });
    await waitsFor(world.bureau, runId, 'go');
    const held = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    const batch = storage.conditionalBatch.bind(storage);
    let slow = true;
    storage.conditionalBatch = async (...parameters) => {
      if (slow && parameters[1].some(({ key }) => key.startsWith(RECORDS))) {
        slow = false;
        reached.resolve();
        await held.promise;
      }
      return batch(...parameters);
    };
    const first = world.bureau.workflows!.signal('go', 'one', { sender: CAROL });
    await reached.promise;
    const second = await world.bureau.workflows!.signal('go', 'two', { sender: DAVE });
    expect(second.delivered).toEqual([runId]);
    return { world, runId, first, held, release, asked: asked.promise };
  }

  it('does not pass the wait the instance moved on to', async () => {
    const { world, runId, first, held, release } = await gates('nothing');
    const engine = world.bureau.durableEngine()!;
    await waitUntil(async () => {
      const events = await engine.getEvents(runId);
      return events.filter((event) => event.type === 'file-workflow:signal-waiting').length === 2;
    });
    held.resolve();
    const { delivered } = await first;
    expect(delivered).toEqual([]);
    await waitsFor(world.bureau, runId, 'go');
    release.resolve();
  });

  // The second signal resolves before the instance has moved on from the wait it answered, as
  // any two signals sent together do, so the test waits until it has.
  it('does not reach a wait the instance has not come to', async () => {
    const { world, runId, first, held, release, asked } = await gates('an agent');
    await asked;
    held.resolve();
    const { delivered } = await first;
    expect(delivered).toEqual([]);
    release.resolve();
    await waitsFor(world.bureau, runId, 'go');
  });
});

describe('a signal sent while the count of waits cannot be read', () => {
  it.each([1, 2])('is still delivered when read %d fails', async (failing) => {
    const { bureau } = await start({ storage: new MemoryStorage() });
    const gate = { kind: 'await-signal', signal: 'go' };
    await bureau.workflows!.create(
      'gated',
      {
        ...workflowDefinition('gated'),
        trigger: { kind: 'manual' as const },
        steps: [gate, gate],
      },
      { actor: BOB },
    );
    const { runId } = await bureau.workflows!.start('gated', { owner: ALICE });
    await waitsFor(bureau, runId, 'go');
    await bureau.workflows!.signal('go', 'one', { sender: ALICE });
    const engine = bureau.durableEngine()!;
    // The second wait is where a count nobody could read used to look like a different wait.
    await waitUntil(async () => {
      const events = await engine.getEvents(runId);
      return events.filter((event) => event.type === 'file-workflow:signal-waiting').length === 2;
    });
    const read = engine.getEvents.bind(engine);
    let reads = 0;
    engine.getEvents = async (...parameters) => {
      reads += 1;
      if (reads === failing) throw new Error('unreadable');
      return read(...parameters);
    };
    const { delivered } = await bureau.workflows!.signal('go', 'two', { sender: ALICE });
    expect(delivered).toEqual([runId]);
    expect(reads).toBeGreaterThanOrEqual(failing);
  });
});

describe('a workflow paused while its starter is being recorded', () => {
  it('is not started', async () => {
    const storage = new MemoryStorage();
    const world = await start({ storage });
    await saveWaiter(world.bureau);
    const saved = await world.bureau.workflows!.get('waiter');
    const batch = storage.conditionalBatch.bind(storage);
    let paused = false;
    storage.conditionalBatch = async (...parameters) => {
      if (!paused && parameters[1].some(({ key }) => key.startsWith(RECORDS))) {
        paused = true;
        await world.bureau.workflows!.pause('waiter', { actor: BOB, expectedHash: saved!.hash! });
      }
      return batch(...parameters);
    };
    expect(await rejectionOf(startWaiter(world.bureau, ALICE))).toMatchObject({
      code: 'NOT_FOUND',
    });
    const { items } = await world.bureau.durableEngine()!.list();
    expect(items).toEqual([]);
  });
});

describe('an origin the caller changes while the signal is on its way', () => {
  it('names the run that sent it on what it starts', async () => {
    const world = await start();
    await saveStarter(world.bureau);
    const origin = { kind: 'agent-run' as const, runId: 'gone', agentId: 'writer' };
    const sent = world.bureau.workflows!.signal('go', null, { origin });
    origin.runId = 'another';
    const { started } = await sent;
    const run = await world.bureau.workflows!.getRun(started[0]!);
    expect(run?.trigger).toMatchObject({ origin: { runId: 'gone' } });
  });
});

describe('input taken back before delivery', () => {
  it('changes nothing about the run it was sent to', async () => {
    const release = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    const writer = createAgent({
      name: 'writer',
      generate: async () => {
        reached.resolve();
        await release.promise;
        return { content: 'written', toolCalls: [] };
      },
    });
    const world = await start({ overrides: { agents: { writer } } });
    const task = await world.bureau.tasks.start('writer', 'go', { principal: ALICE });
    await reached.promise;
    const before = await storedRecord(world.storage, task.id);
    await world.bureau.contexts.input(task.contextId, {
      id: 'follow-up',
      principal: ALICE,
      deliveryMode: 'queue',
      payload: 'also this',
    });
    const retracted = await world.bureau.contexts.retract(task.contextId, {
      id: 'follow-up',
      principal: ALICE,
    });
    expect(retracted.outcome).toBe('retracted');
    release.resolve();
    await task.result();
    expect(await storedRecord(world.storage, task.id)).toBe(before);
  });
});

describe('the maintenance pass', () => {
  /** A minute past the ten the second sighting of a run that is gone must wait. */
  const PAST_GRACE = 11 * 60 * 1000;

  it('keeps the record of a start whose instance is not there yet', async () => {
    const runtime = createManualRuntimeServices();
    const storage = new MemoryStorage();
    const world = await start({ storage, overrides: { runtime } });
    await saveWaiter(world.bureau);
    const engine = world.bureau.durableEngine()!;
    const startRun = engine.start.bind(engine);
    let passed = 0;
    // Both passes run with the record made and the engine not yet told of the instance.
    engine.start = async (...parameters: Parameters<typeof startRun>) => {
      await world.bureau.maintain();
      runtime.setTime(runtime.clock.now() + PAST_GRACE);
      await world.bureau.maintain();
      passed += 1;
      return startRun(...parameters);
    };
    const runId = await startWaiter(world.bureau, ALICE);
    expect(passed).toBe(1);
    expect(await world.bureau.contributorsOf(runId)).toEqual(known(ALICE, BOB));
  });

  it('keeps the record of an instance another process is to recover', async () => {
    const runtime = createManualRuntimeServices();
    const storage = new MemoryStorage();
    const first = await start({ storage, overrides: { runtime } });
    await saveWaiter(first.bureau);
    const runId = await startWaiter(first.bureau, ALICE);
    await first.bureau.dispose();
    const second = await start({ storage, overrides: { runtime } });
    await second.bureau.maintain();
    runtime.setTime(runtime.clock.now() + PAST_GRACE);
    await second.bureau.maintain();
    expect(await storedRecord(storage, runId)).not.toBeNull();
  });
});

describe('the maintenance pass over purged runs', () => {
  it('removes the records of purged runs, and keeps the ones of runs still held', async () => {
    const runtime = createManualRuntimeServices();
    const storage = new MemoryStorage();
    const world = await start({ storage, overrides: { runtime } });
    await saveWaiter(world.bureau);
    const engine = world.bureau.durableEngine()!;
    const running = await startWaiter(world.bureau, ALICE);
    const suspended = await startWaiter(world.bureau, ALICE);
    await engine.suspend(suspended);
    const purged = await startWaiter(world.bureau, ALICE);
    await world.bureau.workflows!.signal('go', null, {
      sender: ALICE,
      maySignalRun: async (runId) => runId === purged,
    });
    await engine.getHandle(purged).result();
    expect(await engine.purgeById(purged)).toBe(true);
    await world.bureau.maintain();
    expect(await storedRecord(storage, purged)).not.toBeNull();
    runtime.setTime(runtime.clock.now() + 10 * 60 * 1000);
    await world.bureau.maintain();
    expect(await storedRecord(storage, purged)).toBeNull();
    expect(await storedRecord(storage, running)).not.toBeNull();
    expect(await storedRecord(storage, suspended)).not.toBeNull();
  });
});
