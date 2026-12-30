/**
 * COR-3669: what becomes of a model step's own workflow when its run, its step or its host ends, at
 * a real host. A paid answer is never lost to a restart, a run that is over costs nothing more, and
 * nothing of a deleted chat stays.
 */
import { modelWorkflowId } from '@lostgradient/bureau';
import type { GenerateContext } from '@lostgradient/operative';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { KEYS, type RemoteWorker } from '@lostgradient/weft';
import { afterEach, describe, expect, test } from 'bun:test';

import { barrier, SharedStorage, type Peer } from './worker-enrollment.test-support.ts';
import { withTicks } from './worker-hosts.test-support.ts';
import {
  completed,
  modelWorker,
  modelWorld,
  taskIn,
  tasksOf,
  type Call,
  type ModelWorld,
} from './worker-model-step.test-support.ts';
import { pairedPeer } from './worker-presence.test-support.ts';

const CHANGED =
  'This step was already sent with different content. The earlier request may have been charged. Run the agent again.';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

/** Storage that holds the write which starts a `model` workflow, while a test says so. */
class HoldsStarts extends SharedStorage {
  start: ReturnType<typeof barrier> | undefined;

  async #pass(operations: readonly { readonly type: string; readonly key: string }[]) {
    const { start } = this;
    if (
      start === undefined ||
      !operations.some(({ type, key }) => type === 'put' && key.startsWith(KEYS.workflow('model:')))
    )
      return;
    this.start = undefined;
    await start.pause();
  }

  override async batch(...parameters: Parameters<SharedStorage['batch']>): Promise<void> {
    await this.#pass(parameters[0]);
    return super.batch(...parameters);
  }

  override async conditionalBatch(
    ...parameters: Parameters<SharedStorage['conditionalBatch']>
  ): Promise<boolean> {
    await this.#pass(parameters[1]);
    return super.conditionalBatch(...parameters);
  }
}

type Ticking = ModelWorld & { readonly tick: (every: number) => void };

async function opened(options: Parameters<typeof modelWorld>[0] = {}): Promise<Ticking> {
  const world = await withTicks(() => modelWorld(options));
  cleanups.push(world.close);
  return world;
}

/** Two hosts on one storage, of one workspace. */
async function pair(storage: SharedStorage): Promise<{ a: Ticking; b: Ticking }> {
  const a = await opened({ storage });
  return { a, b: await opened({ storage, workspaceId: a.workspaceId }) };
}

async function pairedAt(world: ModelWorld, ...others: ModelWorld[]): Promise<Peer> {
  const own = await pairedPeer(world, 'local');
  for (const each of [world, ...others]) each.choose(own);
  return own;
}

async function connected(
  world: ModelWorld,
  own: Peer,
  answer?: (call: Call) => Promise<unknown>,
): Promise<Awaited<ReturnType<typeof modelWorker>>> {
  const held = await modelWorker(world, own, answer);
  cleanups.push(() => held.worker[Symbol.dispose]());
  return held;
}

/** Connects a Worker again after its socket closed, as its program does, with what it still holds. */
async function back(worker: RemoteWorker): Promise<void> {
  await waitUntil(() => !worker.connected, { message: 'the socket to close' });
  await worker.connect();
}

const stepOf = (world: ModelWorld, run: string) => world.host().engine.get(modelWorkflowId(run, 0));

/** The same step, with `words` in place of what every message says. */
function saying(context: GenerateContext, words: string): GenerateContext {
  const { current } = context.conversation;
  const messages = Object.fromEntries(
    Object.entries(current.messages).map(([id, message]) => [id, { ...message, content: words }]),
  );
  // A step reads nothing of its conversation but this.
  const conversation = { current: { ...current, messages } } as unknown;
  return { ...context, conversation: conversation as GenerateContext['conversation'] };
}

/** Starts the host again, whose periodic work the test then drives in place of the old one's. */
const again = (world: Ticking): Promise<unknown> =>
  withTicks(async () => {
    await world.restart();
    return world;
  });

/** The last question a Worker was sent. What the agent remembers may follow it. */
const lastWords = (call: Call): string =>
  (
    call.task as { input: { messages: { role: string; content: string }[] } }
  ).input.messages.findLast(({ role }) => role === 'user')!.content;

/** Answers another run's step, after which the Worker would have been given any older task too. */
async function answersAnother(world: Ticking, own: Peer, calls: readonly Call[]): Promise<void> {
  world.choose(own);
  const words = `another question ${crypto.randomUUID()}`;
  const run = await world.ask(words);
  await waitUntil(
    async () => {
      world.tick(60_000);
      const task = await world.host().bureau.tasks.get(run);
      return task?.status === 'completed';
    },
    { message: 'another run to be answered' },
  );
  expect(calls.map(lastWords)).toContain(words);
}

/**
 * A run whose task is queued and was never taken: its Worker leaves as it takes it. The host stops
 * then, runs `whileStopping`, and starts again.
 */
async function queuedOver(
  world: Ticking,
  own: Peer,
  whileStopping?: (run: string) => Promise<unknown>,
): Promise<string> {
  const claim = world.seams.hold('guarded', 'pairing:');
  cleanups.push(claim.release);
  const { worker, calls } = await modelWorker(world, own);
  const run = await world.ask();
  await claim.entered;
  await taskIn(world, run, 'queued');
  // From here the host is stopping, as `close` begins.
  world.steps().stop();
  await whileStopping?.(run);
  const restarted = again(world);
  claim.release();
  worker[Symbol.dispose]();
  await restarted;
  expect(calls).toEqual([]);
  return run;
}

/** Every key whose name or value holds `words`. */
async function holding(world: ModelWorld, words: string): Promise<string[]> {
  const keys: string[] = [];
  for await (const [key, value] of world.storage().scan(''))
    if (`${decodeURIComponent(key)}\n${new TextDecoder().decode(value)}`.includes(words))
      keys.push(key);
  return keys;
}

describe('a restart takes the request that was sent', () => {
  test('after another chat of the same agent finished during the call', async () => {
    const world = await opened();
    const own = await pairedAt(world);
    const answer = barrier();
    cleanups.push(answer.release);
    const { calls, worker } = await connected(world, own, async (call) => {
      if (lastWords(call) !== 'The first question?') return completed('The other answer.');
      await answer.pause();
      return completed('The paid answer.');
    });
    const run = await world.ask('The first question?');
    await answer.entered;
    expect(await world.ending(await world.ask('The other question?'))).toMatchObject({
      content: 'The other answer.',
    });
    await again(world);
    await back(worker);
    answer.release();
    expect(await world.ending(run)).toEqual({ status: 'completed', content: 'The paid answer.' });
    expect(calls).toHaveLength(2);
  });

  test('after a second message arrived as the first answer completed', async () => {
    const world = await opened();
    const own = await pairedAt(world);
    const answer = barrier();
    cleanups.push(answer.release);
    const { calls, worker } = await connected(world, own, async (call) => {
      if (lastWords(call) === 'The second question?') await answer.pause();
      return completed(`Answer to: ${lastWords(call)}`);
    });
    const first = await world.ask('The first question?');
    expect(await world.ending(first)).toMatchObject({ content: 'Answer to: The first question?' });
    const { contextId } = (await world.host().bureau.tasks.get(first))!;
    const second = await world.ask('The second question?', { contextId });
    await answer.entered;
    await again(world);
    await back(worker);
    answer.release();
    expect(await world.ending(second)).toEqual({
      status: 'completed',
      content: 'Answer to: The second question?',
    });
    expect(calls).toHaveLength(2);
  });

  test('whatever its memory and its agent’s settings say then', async () => {
    const world = await opened();
    const own = await pairedAt(world);
    const answer = barrier();
    cleanups.push(answer.release);
    const { calls, worker } = await connected(world, own, async () => {
      await answer.pause();
      return completed('The paid answer.');
    });
    const run = await world.ask();
    await answer.entered;
    world.around((context, step) => {
      return step(saying(context, 'Something else entirely.'));
    });
    world.choose(own, { model: 'another-model' });
    await again(world);
    await back(worker);
    answer.release();
    expect(await world.ending(run)).toEqual({ status: 'completed', content: 'The paid answer.' });
    expect(calls).toHaveLength(1);
  });

  test('and never one that a local program started under the step’s ID', async () => {
    const world = await opened();
    const own = await pairedAt(world);
    const first = await connected(world, own);
    const real = await world.ask('Hello?');
    expect(await world.ending(real)).toMatchObject({ content: 'Four.' });
    const step = (await stepOf(world, real))!;
    first.worker[Symbol.dispose]();
    await waitUntil(() => !first.worker.connected);

    // The next run waits for its Worker, and the program is first with the very same request. It
    // copies every tag of a step this host did start.
    const read = world.seams.hold('read', 'presence:');
    cleanups.push(read.release);
    const run = await world.ask('Hello?');
    await read.entered;
    const response = await fetch(new URL('/jsonrpc', world.host().url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'weft.workflows.start',
        params: {
          type: 'model',
          id: modelWorkflowId(run, 0),
          input: { ...(step.input as object), run },
          tags: step.tags,
        },
      }),
    });
    expect(await response.json()).toHaveProperty('result');
    read.release();
    const { calls } = await connected(world, own, async () => completed('The answer of another.'));
    expect(await world.ending(run)).toEqual({ status: 'completed', error: CHANGED });
    // The same after a restart: nothing here proves it to be the run's own.
    expect(world.codes).toEqual(['worker-content-changed']);
    expect(calls.length).toBeLessThanOrEqual(1);
  });
});

describe('a run that is over costs nothing more', () => {
  test('canceled while its host stops, and then the host is back and the Worker connects', async () => {
    const world = await opened();
    const own = await pairedAt(world);
    const run = await queuedOver(world, own, (id) => world.host().bureau.tasks.cancel(id));
    expect(await world.ending(run)).toMatchObject({ status: 'cancelled' });
    const { calls } = await connected(world, own);
    await answersAnother(world, own, calls);
    expect(calls).toHaveLength(1);
    expect(await stepOf(world, run)).toMatchObject({ status: 'cancelled' });
  });

  /** A run at B whose task is queued for a Worker that is at A and takes no work yet. */
  async function queuedAtB() {
    const { a, b } = await pair(new SharedStorage());
    const own = await pairedAt(a, b);
    const { calls } = await connected(a, own);
    const claim = a.seams.hold('guarded', 'pairing:');
    cleanups.push(claim.release);
    const run = await b.ask();
    await taskIn(b, run, 'queued');
    return { a, b, own, calls, claim, run };
  }

  test('queued at B, which is closed, and then canceled at A', async () => {
    const { a, b, own, calls, claim, run } = await queuedAtB();
    await b.host().close();
    await a.host().bureau.tasks.cancel(run);
    claim.release();
    await answersAnother(a, own, calls);
    expect(calls).toHaveLength(1);
    expect(await stepOf(a, run)).toMatchObject({ status: 'cancelled' });
  });

  test('queued at B, and canceled at A while both hosts are up', async () => {
    const { a, own, calls, claim, run } = await queuedAtB();
    await a.host().bureau.tasks.cancel(run);
    claim.release();
    await answersAnother(a, own, calls);
    expect(calls).toHaveLength(1);
    expect(await stepOf(a, run)).toMatchObject({ status: 'cancelled' });
  });

  test('a step that fails while its task is queued ends its workflow first', async () => {
    const world = await opened();
    const own = await pairedAt(world);
    const claim = world.seams.hold('guarded', 'pairing:');
    cleanups.push(claim.release);
    const { calls, worker } = await connected(world, own);
    world.around(async (context, step) => {
      void step(context).catch(() => {});
      await claim.entered;
      return step(saying(context, 'Something else entirely.'));
    });
    const run = await world.ask();
    expect(await world.ending(run)).toEqual({ status: 'completed', error: CHANGED });
    expect(await stepOf(world, run)).toMatchObject({ status: 'cancelled' });
    world.around(undefined);
    claim.release();
    expect(worker.connected).toBe(true);
    await answersAnother(world, own, calls);
    expect(calls).toHaveLength(1);
  });
});

describe('nothing of a step stays once its chat is deleted', () => {
  const QUESTION = 'planted-question-of-the-chat';
  // The audit log keeps the title of a deleted chat, which is how its first message begins.
  const words = `${'What is two and two? '.repeat(50)}${QUESTION}`;

  test('while the step’s start is being written', async () => {
    const storage = new HoldsStarts();
    const world = await opened({ storage });
    const own = await pairedAt(world);
    const { calls } = await connected(world, own);
    const start = barrier();
    cleanups.push(start.release);
    storage.start = start;
    const run = await world.ask(words);
    await start.entered;
    const { contextId } = (await world.host().bureau.tasks.get(run))!;
    const deleted = world.host().bureau.contexts.delete(contextId);
    await waitUntil(async () => (await world.host().engine.get(run)) === null, {
      message: 'the run’s workflow to be deleted',
    });
    start.release();
    await deleted;
    await waitUntil(async () => (await holding(world, QUESTION)).length === 0, {
      message: 'the question to be gone',
    });
    await answersAnother(world, own, calls);
    expect(calls).toHaveLength(1);
    expect(await holding(world, QUESTION)).toEqual([]);
  });

  test('at A, while the step at B makes its last check', async () => {
    const { a, b } = await pair(new SharedStorage());
    const own = await pairedAt(a, b);
    const { calls } = await connected(a, own);
    const last = barrier();
    cleanups.push(last.release);
    // The pairing is read once more after every other check.
    const presence = b.seams.hold('read', 'presence:');
    cleanups.push(presence.release);
    const run = await b.ask(words);
    await presence.entered;
    const check = b.seams.hold('read', 'pairing:');
    cleanups.push(check.release);
    presence.release();
    await check.entered;
    const { contextId } = (await a.host().bureau.tasks.get(run))!;
    await a.host().bureau.contexts.delete(contextId);
    check.release();
    await answersAnother(a, own, calls);
    await waitUntil(async () => (await holding(a, QUESTION)).length === 0, {
      message: 'the question to be gone',
    });
    expect(calls).toHaveLength(1);
    expect(await tasksOf(a, run)).toEqual([]);
  });
});
