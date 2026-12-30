/**
 * COR-3422 — who `bureau.contributorsOf` says shaped a run, for each way a run starts, and what it
 * says when a definition is edited between being read and the run being recorded.
 */
import {
  definePlugin,
  defineTrigger,
  type PluginTriggerContext,
} from '@lostgradient/interborough-plugin';
import {
  type BackendDescriptor,
  createAgent,
  type GenerateContext,
  withBackendDescriptors,
} from '@lostgradient/operative';
import { MemoryStorage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { createTool } from 'armorer';
import { afterEach, describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { reviewContinuationCommandId } from './http/review-continuation.ts';
import { createBureauHandler, createMemoryAssetStorage } from './index.ts';
import type { RunContributors } from './run-contributors.ts';
import { KNOWN_MODEL } from './testing/agent-file-fixtures.test-support.ts';
import {
  agentDefinition,
  ALICE,
  BOB,
  type EditorWorld,
  openEditorWorld,
  workflowDefinition,
} from './testing/definition-editor-bureau.test-support.ts';
import { CHECK, createCheckValidator, GOAL_BOUNDS } from './testing/goal-fixtures.test-support.ts';
import { createVendorCatalog } from './testing/vendor-catalog.test-support.ts';

const CAROL = 'api-key:carol';
const DAVE = 'api-key:dave';
const RECORDS = 'bureau-run-contributors:v1:';
const UNKNOWN = { known: false } satisfies RunContributors;
const known = (...people: string[]): RunContributors => ({
  known: true,
  people: people.toSorted(),
});

/** Storage that runs an action just before the first write of a key that holds `fragment`. */
class BarrierStorage extends MemoryStorage {
  #barrier: { fragment: string; action: () => Promise<unknown> } | undefined;
  #readBarrier: { fragment: string; action: () => Promise<unknown> } | undefined;
  /** How many barriers were reached: a test whose edit never ran proves nothing. */
  reached = 0;

  beforeWriteOf(fragment: string, action: () => Promise<unknown>): void {
    this.#barrier = { fragment, action };
  }

  async #pass(keys: readonly string[]): Promise<void> {
    const barrier = this.#barrier;
    if (barrier === undefined || !keys.some((key) => key.includes(barrier.fragment))) return;
    this.#barrier = undefined;
    this.reached += 1;
    await barrier.action();
  }

  /** As {@link beforeWriteOf}, before a read. */
  beforeReadOf(fragment: string, action: () => Promise<unknown>): void {
    this.#readBarrier = { fragment, action };
  }

  override async get(...parameters: Parameters<MemoryStorage['get']>) {
    const barrier = this.#readBarrier;
    if (barrier !== undefined && parameters[0].startsWith(barrier.fragment)) {
      this.#readBarrier = undefined;
      this.reached += 1;
      await barrier.action();
    }
    return super.get(...parameters);
  }

  override async put(...parameters: Parameters<MemoryStorage['put']>) {
    await this.#pass([parameters[0]]);
    return super.put(...parameters);
  }

  override async conditionalBatch(...parameters: Parameters<MemoryStorage['conditionalBatch']>) {
    await this.#pass(parameters[1].map((operation) => operation.key));
    return super.conditionalBatch(...parameters);
  }

  override async batch(...parameters: Parameters<MemoryStorage['batch']>) {
    await this.#pass(parameters[0].map((operation) => operation.key));
    return super.batch(...parameters);
  }
}

const worlds: EditorWorld[] = [];
async function start(...options: Parameters<typeof openEditorWorld>) {
  const world = await openEditorWorld(...options);
  worlds.push(world);
  return world;
}
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.dispose();
});

async function overrideAgent(world: EditorWorld, name: string, by: string, text = `by ${by}`) {
  const { hash } = (await world.bureau.agents.overrides.get(name))!;
  await world.bureau.agents.overrides.save(
    name,
    { instructions: text },
    { expectedHash: hash, savedBy: by },
  );
}

/** Agents and models that answer with everything they were asked over. */
function echoing() {
  const echo = async (context: GenerateContext) => ({
    content: JSON.stringify(context.conversation.getMessages().map((message) => message.content)),
    toolCalls: [],
  });
  return {
    agents: {
      writer: createAgent({ name: 'writer', generate: echo }),
      helper: createAgent({ name: 'helper', generate: echo }),
    },
    models: {
      catalog: createVendorCatalog().descriptors,
      generate: (descriptor: BackendDescriptor) => withBackendDescriptors(echo, [descriptor]),
    },
  };
}

/** Runs `agentName` for `principal` and answers who shaped that run once it ended. */
async function ran(world: EditorWorld, agentName: string, principal?: string) {
  const task = await world.bureau.tasks.start(
    agentName,
    'go',
    principal === undefined ? {} : { principal },
  );
  await task.result();
  return { id: task.id, task, answer: await world.bureau.contributorsOf(task.id) };
}

async function answerOf(world: EditorWorld, agentName: string, principal?: string) {
  const { answer } = await ran(world, agentName, principal);
  return answer;
}

/** `writer`, which calls a tool, then fails; a continuation of that turn finishes it. */
function failingWriter() {
  return createAgent({
    name: 'writer',
    tools: {
      noop: createTool({
        name: 'noop',
        description: 'Does nothing',
        input: z.object({}),
        execute: async () => 'ok',
      }),
    },
    generate: async (context) => {
      if (context.conversation.current.ids.at(-1)?.endsWith(':continuation')) {
        return { content: 'and on.', toolCalls: [] };
      }
      const last = context.conversation.getMessages().at(-1);
      if (last?.toolResult !== undefined) throw new Error('the model failed');
      return { content: '', toolCalls: [{ name: 'noop', arguments: {} }] };
    },
  });
}

/** Starts a turn of `writer` for `ALICE` that fails after its tool call. */
async function failedTurn(world: EditorWorld) {
  const failed = await world.bureau.tasks.start('writer', 'go', { principal: ALICE });
  await waitUntil(async () => {
    const session = await world.bureau.contexts.get(failed.contextId);
    return session?.metadata['lastRunStatus'] === 'error';
  });
  return failed;
}

/** The runs of `agentName` the engine holds, once there is one. */
async function engineRun(world: EditorWorld, type: string) {
  const engine = world.bureau.durableEngine()!;
  let id: string | undefined;
  await waitUntil(async () => {
    const listed = await engine.list();
    id = listed.items.find((item) => item.type === type)?.id;
    return id !== undefined;
  });
  return id!;
}

async function answerOnceRecorded(world: EditorWorld, runId: string) {
  await waitUntil(
    async () => (await world.storage.get(`${RECORDS}${encodeURIComponent(runId)}`)) !== null,
  );
  await world.bureau.durableEngine()!.getHandle(runId).result();
  return world.bureau.contributorsOf(runId);
}

describe('a chat run', () => {
  it('names who started it, and nobody for the deployment’s own agent', async () => {
    const world = await start();
    expect(await answerOf(world, 'writer', ALICE)).toEqual(known(ALICE));
    expect(await answerOf(world, 'writer')).toEqual(known());
  });

  it('names the editor of the agent beside who started it', async () => {
    const world = await start();
    await overrideAgent(world, 'writer', BOB);
    expect(await answerOf(world, 'writer', ALICE)).toEqual(known(ALICE, BOB));
    await world.bureau.agents.create('researcher', agentDefinition(), { savedBy: CAROL });
    expect(await answerOf(world, 'researcher', ALICE)).toEqual(known(ALICE, CAROL));
  });

  it('is not fully known when nobody can name an editor', async () => {
    const world = await start();
    await overrideAgent(world, 'writer', 'anonymous:local');
    expect(await answerOf(world, 'writer', ALICE)).toEqual(UNKNOWN);
    world.agentSource.set('byhand', `---\nmodel: ${KNOWN_MODEL}\n---\nHi.\n`);
    await world.bureau.agents.refresh();
    expect(await answerOf(world, 'byhand', ALICE)).toEqual(UNKNOWN);
  });

  it('names whoever saved each version that has the pinned overrides', async () => {
    const world = await start();
    await overrideAgent(world, 'writer', BOB, 'One.');
    await overrideAgent(world, 'writer', CAROL, 'Two.');
    await overrideAgent(world, 'writer', DAVE, 'One.');
    expect(await answerOf(world, 'writer', ALICE)).toEqual(known(ALICE, BOB, DAVE));
  });

  it.each([
    ['a code agent', 'writer'],
    ['a file agent', 'researcher'],
  ])('names the editor of the %s revision it was resolved from', async (_kind, name) => {
    const storage = new BarrierStorage();
    const world = await start({ storage, overrides: echoing() });
    if (name === 'writer') await overrideAgent(world, name, BOB);
    else {
      await world.bureau.agents.create(name, agentDefinition('Original.\n'), { savedBy: BOB });
    }
    // Between the definition being resolved and its editor being read, somebody else edits it.
    // The first storage operation of a start that follows the resolution, for each kind.
    const edit = async () => {
      if (name === 'writer') return overrideAgent(world, name, CAROL);
      const detail = await world.bureau.agents.detail(name);
      await world.bureau.agents.update(name, agentDefinition('Changed.\n'), {
        expectedHash: detail!.definitionHash!,
        savedBy: CAROL,
      });
    };
    if (name === 'writer') storage.beforeReadOf('bureau-agent-override-version:', edit);
    else storage.beforeWriteOf('bureau-agent-run:', edit);
    const { answer, task } = await ran(world, name, ALICE);
    expect(storage.reached).toBe(1);
    // What the run was asked over is the revision whose editor the record names.
    const { content } = await task.result();
    expect(content).toContain(name === 'writer' ? `by ${BOB}` : 'Original.');
    expect(content).not.toContain(name === 'writer' ? `by ${CAROL}` : 'Changed.');
    expect(answer).toEqual(known(ALICE, BOB));
  });

  it('that resumes a failed turn holds that turn’s people too', async () => {
    const world = await start({ overrides: { agents: { writer: failingWriter() } } });
    await overrideAgent(world, 'writer', BOB);
    const failed = await failedTurn(world);
    // Only the failed turn ran on what Bob saved: the continuation holds him through that turn.
    await overrideAgent(world, 'writer', CAROL);
    const resumed = await world.bureau.contexts.resumeTurn(failed.contextId, {
      owner: ALICE,
      commandId: 'resume-1',
      runId: failed.id,
    });
    await waitUntil(async () => {
      const session = await world.bureau.contexts.get(failed.contextId);
      return session?.metadata['lastRunStatus'] === 'completed';
    });
    expect(await world.bureau.contributorsOf(resumed.runId)).toEqual(known(ALICE, BOB, CAROL));
  });
});

describe('the continuation of a decided review', () => {
  it('holds the people of the run it answers', async () => {
    const world = await start({ overrides: { agents: { writer: failingWriter() } } });
    await overrideAgent(world, 'writer', BOB);
    const first = await failedTurn(world);
    await overrideAgent(world, 'writer', CAROL);
    // The command id a review continuation starts under, over a conversation that ends in a
    // tool result as a decided approval's does.
    const next = await world.bureau.tasks.start(
      'writer',
      { continue: true },
      {
        contextId: first.contextId,
        principal: ALICE,
        commandId: reviewContinuationCommandId(first.contextId, first.id),
      },
    );
    expect(await world.bureau.contributorsOf(next.id)).toEqual(known(ALICE, BOB, CAROL));
  });
});

describe('a goal', () => {
  it('names who started it, and the editor of its agent', async () => {
    const world = await start({ overrides: { validators: [createCheckValidator()] } });
    await overrideAgent(world, 'writer', BOB);
    const created = await world.bureau.goals.create({
      agentName: 'writer',
      prompt: 'work',
      identity: { name: 'goal', version: '1' },
      validator: CHECK,
      bounds: GOAL_BOUNDS,
      retryPolicy: { retryOn: ['validator-fail-retryable'] },
      principal: ALICE,
    });
    expect(created).toMatchObject({ outcome: 'created' });
    const attempt = await engineRun(world, 'agentRun');
    expect(await answerOnceRecorded(world, attempt)).toEqual(known(ALICE, BOB));
  });
});

describe('a child an agent starts', () => {
  it('holds its parent’s people and its own agent’s editor', async () => {
    // The parent stays running while it starts the child, which only a running run may.
    const release = Promise.withResolvers<void>();
    const world = await start({
      overrides: {
        agents: {
          writer: createAgent({
            name: 'writer',
            generate: async () => {
              await release.promise;
              return { content: 'writer', toolCalls: [] };
            },
          }),
          helper: createAgent({
            name: 'helper',
            generate: async () => ({ content: 'helper', toolCalls: [] }),
          }),
        },
      },
    });
    await overrideAgent(world, 'helper', BOB);
    await overrideAgent(world, 'writer', DAVE);
    const parent = await world.bureau.tasks.start('writer', 'go', { principal: ALICE });
    const child = await world.bureau.children.dispatch({
      parentRunId: parent.id,
      agentName: 'helper',
      input: 'go',
      principal: ALICE,
    });
    if (child.outcome !== 'started') throw new Error(JSON.stringify(child));
    expect(await answerOnceRecorded(world, child.child.childRunId)).toEqual(
      known(ALICE, BOB, DAVE),
    );
    release.resolve();
    await parent.result();
  });
});

/** The file `digest`, saved by `by`, whose step runs `agentName`. */
function saveWorkflow(world: EditorWorld, by: string, agentName = 'writer') {
  return world.bureau.workflows!.create(
    'digest',
    {
      ...workflowDefinition('digest', 'Write the digest', agentName),
      trigger: { kind: 'manual' as const },
    },
    { actor: by },
  );
}

/** The run of the `agentRun` type the engine holds, which is the step's. */
async function stepRunOf(world: EditorWorld) {
  return engineRun(world, 'agentRun');
}

describe('a workflow instance', () => {
  it('names who started it and who saved it, and so does its step', async () => {
    const world = await start();
    await saveWorkflow(world, BOB);
    const { runId } = await world.bureau.workflows!.start('digest', { owner: ALICE });
    expect(await answerOnceRecorded(world, runId)).toEqual(known(ALICE, BOB));
    expect(await answerOnceRecorded(world, await stepRunOf(world))).toEqual(known(ALICE, BOB));
  });

  // The agent's own start tool is in `run-contributors-changes.test.ts`.
  it('whose origin is a run takes that run’s people, not the start’s owner', async () => {
    const world = await start();
    await saveWorkflow(world, BOB);
    await overrideAgent(world, 'writer', CAROL);
    const caller = await ran(world, 'writer', ALICE);
    const { runId } = await world.bureau.workflows!.start('digest', {
      owner: DAVE,
      origin: { kind: 'agent-run', runId: caller.id, agentId: 'writer' },
    });
    expect(await answerOnceRecorded(world, runId)).toEqual(known(ALICE, BOB, CAROL));
  });

  it('is not fully known when the run that started it is not', async () => {
    const world = await start();
    await saveWorkflow(world, BOB);
    const { runId } = await world.bureau.workflows!.start('digest', {
      owner: DAVE,
      origin: { kind: 'agent-run', runId: 'gone', agentId: 'writer' },
    });
    expect(await answerOnceRecorded(world, runId)).toEqual(UNKNOWN);
  });

  it('never names only an editor saved after the revision it is pinned to', async () => {
    const world = await start({ overrides: echoing() });
    await saveWorkflow(world, BOB);
    const engine = world.bureau.durableEngine()!;
    const startRun = engine.start.bind(engine);
    let edited = false;
    // Between the engine pinning the revision and the run being recorded, the file is saved again.
    engine.start = async (...parameters: Parameters<typeof startRun>) => {
      const handle = await startRun(...parameters);
      if (!edited) {
        edited = true;
        const detail = await world.bureau.workflows!.get('digest');
        await world.bureau.workflows!.update(
          'digest',
          {
            ...workflowDefinition('digest', 'Changed'),
            trigger: { kind: 'manual' as const },
          },
          { expectedHash: detail!.hash!, actor: CAROL },
        );
      }
      return handle;
    };
    const { runId } = await world.bureau.workflows!.start('digest', { owner: ALICE });
    expect(edited).toBe(true);
    expect(await answerOnceRecorded(world, runId)).toEqual(known(ALICE, BOB));
    // The step ran the message of the revision the record names, not the later one.
    const step = await stepRunOf(world);
    const ended = JSON.stringify(await engine.getHandle(step).result());
    expect(ended).toContain('Write the digest');
    expect(ended).not.toContain('Changed');
  });

  it('of a schedule its own file holds names the file’s editor, through its step’s subagent', async () => {
    let dispatched = false;
    const descriptors = createVendorCatalog().descriptors;
    const world = await start({
      overrides: {
        agentApprovalSecret: 'contributors-secret',
        models: {
          catalog: descriptors,
          generate: (descriptor) =>
            withBackendDescriptors(
              async (context) => {
                const messages = JSON.stringify(context.conversation.getMessages());
                if (!dispatched && messages.includes('DISPATCHER')) {
                  dispatched = true;
                  return {
                    content: '',
                    toolCalls: [
                      {
                        name: 'bureau__child-runs-dispatch',
                        arguments: { agent: 'summarizer', input: 'x' },
                      },
                    ],
                  };
                }
                return { content: 'done', toolCalls: [] };
              },
              [descriptor],
            ),
        },
      },
    });
    const { agents } = world.bureau;
    await agents.create('summarizer', agentDefinition('Summarize.\n'), { savedBy: CAROL });
    await agents.create(
      'researcher',
      {
        ...agentDefinition('DISPATCHER.\n'),
        tools: ['bureau:child-runs-dispatch'],
        children: ['summarizer'],
        approvals: { 'bureau:child-runs-dispatch': 'never' },
      },
      { savedBy: DAVE },
    );
    await world.bureau.workflows!.create(
      'digest',
      workflowDefinition('digest', 'Write the digest', 'researcher'),
      { actor: BOB },
    );
    const page = await world.bureau.schedules.list();
    const schedule = page!.items.find((item) => item.id.startsWith('bureau-workflow-schedule:'))!;
    await world.bureau.maintain(schedule.nextFireAt!);
    const engine = world.bureau.durableEngine()!;
    let children: string[] = [];
    await waitUntil(async () => {
      const listed = await engine.list();
      children = listed.items.filter((item) => item.type === 'agentRun').map((item) => item.id);
      return children.length === 2;
    });
    const answers = await Promise.all(children.map((id) => answerOnceRecorded(world, id)));
    expect(answers).toContainEqual(known(BOB, DAVE));
    expect(answers).toContainEqual(known(BOB, CAROL, DAVE));
  });
});

/** A plugin whose `x:watch` trigger a test fires by hand. */
function watchPlugin() {
  const contexts: PluginTriggerContext[] = [];
  const descriptor = definePlugin({
    name: 'x',
    version: '1.0.0',
    description: 'Fires triggers.',
    setup: () => ({
      triggers: [
        defineTrigger({
          name: 'watch',
          description: 'Watches.',
          configuration: z.object({}),
          start: async (context) => {
            contexts.push(context);
            return () => undefined;
          },
        }),
      ],
    }),
  });
  return {
    contexts,
    entry: { descriptor, source: 'package' as const, location: '@example/x' },
  };
}

describe('a trigger’s instance', () => {
  it('names the file’s editor and no starter', async () => {
    const plugin = watchPlugin();
    const world = await start({ overrides: { plugins: [plugin.entry] } });
    await world.bureau.workflows!.create(
      'digest',
      { ...workflowDefinition('digest'), trigger: { kind: 'x:watch' } },
      { actor: BOB },
    );
    await waitUntil(() => plugin.contexts.length === 1);
    const fired = await plugin.contexts[0]!.fire({});
    if (fired.outcome !== 'started') throw new Error(JSON.stringify(fired));
    expect(await answerOnceRecorded(world, fired.runId)).toEqual(known(BOB));
  });
});

describe('a signal’s instance', () => {
  it('names who sent the signal and who saved the file', async () => {
    const world = await start();
    await world.bureau.workflows!.create(
      'digest',
      { ...workflowDefinition('digest'), trigger: { kind: 'signal', name: 'go' } },
      { actor: BOB },
    );
    const { started } = await world.bureau.workflows!.signal('go', null, { owner: ALICE });
    expect(await answerOnceRecorded(world, started[0]!)).toEqual(known(ALICE, BOB));
  });
});

describe('a hook’s instance', () => {
  it('names the hook’s editor as the delivery was queued, and not its owner as starter', async () => {
    const storage = new BarrierStorage();
    const world = await start({ storage });
    await saveWorkflow(world, BOB);
    // Only the local owner may start workflows from a hook, unless a host says otherwise.
    const hook = await world.bureau.hooks!.create({
      action: { type: 'start-workflow', workflowId: 'digest' },
      events: ['run.settled', 'run.error'],
    });
    await world.bureau.hooks!.update(hook.id, { events: ['run.settled'], principal: DAVE });
    // The delivery is written, then the hook is edited before its first attempt runs.
    let edited = false;
    const batch = storage.conditionalBatch.bind(storage);
    storage.conditionalBatch = async (...parameters) => {
      const committed = await batch(...parameters);
      if (!edited && parameters[1].some(({ key }) => key.startsWith('bureau-hook-delivery:'))) {
        edited = true;
        await world.bureau.hooks!.update(hook.id, { events: ['run.error'], principal: ALICE });
      }
      return committed;
    };
    await ran(world, 'writer');
    const instance = await engineRun(world, 'digest');
    expect(edited).toBe(true);
    expect(await answerOnceRecorded(world, instance)).toEqual(known(BOB, DAVE));
    // The editor carried with the delivery is in no answer about it, and in no event.
    const published: unknown[] = [];
    for await (const envelope of world.bureau.internals.eventFeed.feed.replay()) {
      published.push(envelope);
    }
    const read = JSON.stringify([await world.bureau.hooks!.deliveries(hook.id), published]);
    expect(read).toContain('start-workflow');
    expect(read).not.toContain('definitionEditor');
    expect(read).not.toContain(DAVE);
  });
});

describe('a schedule’s fire', () => {
  async function scheduled(world: EditorWorld) {
    const summary = await world.bureau.schedules.create(
      { agentName: 'writer', input: 'check in', spec: '1h' },
      { actor: { principal: BOB } },
    );
    return summary!;
  }

  it('names the schedule’s editor and the agent’s, and nobody as starter', async () => {
    const world = await start();
    await overrideAgent(world, 'writer', CAROL);
    const summary = await scheduled(world);
    await world.bureau.maintain(summary.nextFireAt!);
    const fired = await engineRun(world, 'agentRun');
    expect(await answerOnceRecorded(world, fired)).toEqual(known(BOB, CAROL));
  });

  it('is not fully known when another process edited it between the fire and the record', async () => {
    const storage = new BarrierStorage();
    const world = await start({ storage });
    const summary = await scheduled(world);
    // The firing Bureau holds the schedule while it launches the run, so only another process
    // that shares the store can edit it then.
    const other = await start({ storage });
    // Only its timing changes, so the input it fired with says nothing about the edit.
    storage.beforeWriteOf('bureau-task', () =>
      other.bureau.schedules.update(summary.id, { spec: '2h' }, { actor: { principal: DAVE } }),
    );
    await world.bureau.maintain(summary.nextFireAt!);
    const fired = await engineRun(world, 'agentRun');
    expect(await answerOnceRecorded(world, fired)).toEqual(UNKNOWN);
    expect(storage.reached).toBe(1);
  });
});

describe('a run recovery resumes on a newer definition', () => {
  /** A Bureau over `storage` whose `writer` answers from `generate`. */
  const over = (storage: MemoryStorage, generate: () => Promise<string>) =>
    start({
      storage,
      overrides: {
        agents: {
          writer: createAgent({
            name: 'writer',
            generate: async () => ({ content: await generate(), toolCalls: [] }),
          }),
        },
      },
    });

  it('records that definition’s editor before it is used', async () => {
    const storage = new MemoryStorage();
    const reached = Promise.withResolvers<void>();
    const first = await over(storage, () => {
      reached.resolve();
      return new Promise<never>(() => {});
    });
    await overrideAgent(first, 'writer', BOB, 'One.');
    const task = await first.bureau.tasks.start('writer', 'go', { principal: ALICE });
    await reached.promise;
    // A newer version with the same overrides: recovery refuses one that changed them (COR-2230).
    await overrideAgent(first, 'writer', CAROL, 'Two.');
    await overrideAgent(first, 'writer', DAVE, 'One.');

    // What the record holds as the newer version answers: the Bureau may still be opening.
    let held: unknown;
    const second = await over(storage, async () => {
      const bytes = await storage.get(`${RECORDS}${task.id}`);
      held = JSON.parse(new TextDecoder().decode(bytes!));
      return 'done';
    });
    await waitUntil(async () => {
      const session = await second.bureau.contexts.get(task.contextId);
      return session?.metadata['lastRunStatus'] === 'completed';
    });
    expect(held).toMatchObject({ state: 'complete', people: [ALICE, BOB, DAVE] });
    expect(await second.bureau.contributorsOf(task.id)).toEqual(known(ALICE, BOB, DAVE));
    // Its chat holds them too, since what the run wrote there is sent with every later run of it.
    expect(await second.bureau.contributorsOfContext(task.id)).toEqual(known(ALICE, BOB, DAVE));
  });
});

describe('an editor that is a run', () => {
  it('is replaced by the people of that run', async () => {
    const world = await start();
    const author = await ran(world, 'writer', CAROL);
    await overrideAgent(world, 'helper', `agent-run:${author.id}`);
    expect(await answerOf(world, 'helper', ALICE)).toEqual(known(ALICE, CAROL));
    await overrideAgent(world, 'helper', 'agent-run:gone', 'again');
    expect(await answerOf(world, 'helper', ALICE)).toEqual(UNKNOWN);
  });
});

describe('a start repeated under one key', () => {
  it('keeps the people of the start that made the instance', async () => {
    const world = await start();
    await saveWorkflow(world, BOB);
    const request = { owner: ALICE, idempotencyKey: 'once' };
    const { runId } = await world.bureau.workflows!.start('digest', request);
    const again = await world.bureau.workflows!.start('digest', { ...request, owner: DAVE });
    expect(again.runId).toBe(runId);
    expect(await answerOnceRecorded(world, runId)).toEqual(known(ALICE, BOB));
    expect(await answerOnceRecorded(world, await stepRunOf(world))).toEqual(known(ALICE, BOB));
  });
});

describe('two starts at once under one key', () => {
  it('never leave out either starter', async () => {
    const world = await start();
    await saveWorkflow(world, BOB);
    const [one, two] = await Promise.all(
      [ALICE, DAVE].map((owner) =>
        world.bureau.workflows!.start('digest', { owner, idempotencyKey: 'once' }),
      ),
    );
    expect(two!.runId).toBe(one!.runId);
    expect(await answerOnceRecorded(world, one!.runId)).toEqual(known(ALICE, BOB, DAVE));
  });
});

describe('a record that cannot be read', () => {
  it.each([
    ['truncated', '{"version":1,"state":"comp'],
    ['newer', '{"version":2,"state":"complete","people":["api-key:bob"],"generation":0}'],
  ])('%s: reads as not fully known, and the run and its task still load', async (_kind, text) => {
    const world = await start();
    const { id, task } = await ran(world, 'writer', ALICE);
    await world.storage.put(`${RECORDS}${id}`, new TextEncoder().encode(text));
    expect(await world.bureau.contributorsOf(id)).toEqual(UNKNOWN);
    expect(await world.bureau.tasks.get(id)).toMatchObject({ status: 'completed' });
    expect(await world.bureau.contexts.get(task.contextId)).toBeDefined();
  });
});

describe('a hook delivery queued before editors were carried', () => {
  it('still delivers, and its instance is not fully known', async () => {
    const storage = new BarrierStorage();
    const world = await start({ storage });
    await saveWorkflow(world, BOB);
    const hook = await world.bureau.hooks!.create({
      action: { type: 'start-workflow', workflowId: 'digest' },
      events: ['run.settled'],
    });
    const batch = storage.conditionalBatch.bind(storage);
    let stripped = false;
    storage.conditionalBatch = (conditions, operations) =>
      batch(
        conditions,
        operations.map((operation) => {
          if (stripped || operation.type !== 'put') return operation;
          if (!operation.key.startsWith('bureau-hook-delivery:')) return operation;
          const record = JSON.parse(new TextDecoder().decode(operation.value)) as object;
          if (!('definitionEditor' in record)) return operation;
          const { definitionEditor: _carried, ...older } = record;
          stripped = true;
          return { ...operation, value: new TextEncoder().encode(JSON.stringify(older)) };
        }),
      );
    await ran(world, 'writer');
    const instance = await engineRun(world, 'digest');
    expect(await answerOnceRecorded(world, instance)).toEqual(UNKNOWN);
    expect(stripped).toBe(true);
    expect(await world.bureau.hooks!.deliveries(hook.id)).toContainEqual(
      expect.objectContaining({ status: 'delivered' }),
    );
  });
});

describe('what a caller can read', () => {
  it('is the same whether or not a run has a record, and names no editor', async () => {
    const world = await start({
      overrides: { id: 'contributors', assets: { storage: createMemoryAssetStorage() } },
    });
    await overrideAgent(world, 'writer', BOB);
    const { id, task } = await ran(world, 'writer');
    const handler = createBureauHandler(world.bureau, { unauthenticatedAccess: 'allow' });
    const read = async () => {
      const answers: string[] = [];
      for (const [method, params] of [
        ['bureau.tasks.get', { taskId: task.id }],
        ['bureau.tasks.list', {}],
        ['bureau.contexts.get', { contextId: task.contextId }],
        ['bureau.audit.query', {}],
      ] as const) {
        const response = await handler(
          new Request('http://localhost/jsonrpc', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
          }),
        );
        const answer = (await response.json()) as { result?: unknown };
        // An answer that failed would hold nothing to leak into.
        expect({ method, answered: answer.result !== undefined, answer }).toMatchObject({
          answered: true,
        });
        answers.push(JSON.stringify(answer));
      }
      return answers.join('\n');
    };
    expect(await world.bureau.contributorsOf(id)).toEqual(known(BOB));
    const before = await read();
    await world.storage.delete(`${RECORDS}${id}`);
    expect(await world.bureau.contributorsOf(id)).toEqual(UNKNOWN);
    expect(await read()).toBe(before);
    expect(before).not.toContain(BOB);
    expect(before).not.toContain('contributor');
  });
});

describe('an install with one person (COR-3669)', () => {
  const PERSON = 'anonymous:local';
  const alone = (state: { shared: boolean }) =>
    start({ overrides: { isWorkspaceShared: () => state.shared } });

  it('names them for an agent that names nobody, until there are members', async () => {
    const state = { shared: false };
    const world = await alone(state);
    await overrideAgent(world, 'writer', PERSON);
    const { id, answer } = await ran(world, 'writer', PERSON);
    expect(answer).toEqual(known(PERSON));
    state.shared = true;
    // No member is `anonymous:local`, so whoever asks refuses the earlier run too.
    expect(await world.bureau.contributorsOf(id)).toEqual(known(PERSON));
    expect(await answerOf(world, 'writer', PERSON)).toEqual(UNKNOWN);
  });

  it('names a key for the versions it saved of a workflow, beside theirs', async () => {
    const world = await alone({ shared: false });
    const definition = { ...workflowDefinition('digest'), trigger: { kind: 'manual' as const } };
    await world.bureau.workflows!.create('digest', definition, { actor: BOB });
    const { hash } = (await world.bureau.workflows!.get('digest'))!;
    // Another title leaves the engine's version, so which of the two ran can't be told.
    await world.bureau.workflows!.update(
      'digest',
      { ...definition, title: 'The digest' },
      { expectedHash: hash, actor: PERSON },
    );
    const { runId } = await world.bureau.workflows!.start('digest', { owner: PERSON });
    expect(await answerOnceRecorded(world, runId)).toEqual(known(PERSON, BOB));
  });

  it('names them for an agent they try and never save', async () => {
    const world = await alone({ shared: false });
    const tried = await world.bureau.agents.try(agentDefinition(), 'hello', { principal: PERSON });
    await world.bureau.durableEngine()!.getHandle(tried.taskId).result();
    expect(await world.bureau.contributorsOf(tried.taskId)).toEqual(known(PERSON));
  });
});

describe('a record that lasts', () => {
  it('is read after a restart, and goes with its run', async () => {
    const storage = new MemoryStorage();
    const first = await start({ storage });
    const { id, task } = await ran(first, 'writer', ALICE);
    await first.dispose();
    worlds.length = 0;
    const world = await start({ storage });
    expect(await world.bureau.contributorsOf(id)).toEqual(known(ALICE));
    await world.bureau.contexts.delete(task.contextId);
    expect(await world.storage.get(`${RECORDS}${id}`)).toBeNull();
  });

  it('goes when its task expires', async () => {
    const world = await start({ overrides: { retention: { tasks: { olderThan: 0 } } } });
    const { id } = await ran(world, 'writer', ALICE);
    expect(await world.bureau.contributorsOf(id)).toEqual(known(ALICE));
    await waitUntil(async () => {
      // A task keeps its run while its creation receipt is held, a day by default.
      await world.bureau.maintain(Date.now() + 172_800_000);
      return (await world.bureau.tasks.get(id)) === undefined;
    });
    expect(await world.storage.get(`${RECORDS}${id}`)).toBeNull();
  });

  it('that could not be written starts the run all the same', async () => {
    const world = await start();
    world.stopRecording(RECORDS);
    const storage = world.storage;
    storage.conditionalBatch = (
      (batch) =>
      async (...parameters: Parameters<typeof batch>) => {
        if (parameters[1].some(({ key }) => key.startsWith(RECORDS))) throw new Error('full');
        return batch(...parameters);
      }
    )(storage.conditionalBatch.bind(storage));
    const { answer, id } = await ran(world, 'writer', ALICE);
    expect(answer).toEqual(UNKNOWN);
    expect(await world.bureau.tasks.get(id)).toMatchObject({ status: 'completed' });
  });
});
