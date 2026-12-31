/**
 * COR-3669: what becomes of a model step's own workflow when its run, its step or its host ends, at
 * a real host. A paid answer is never lost to a restart, a run that is over costs nothing more, and
 * nothing of a deleted chat stays.
 */
import { modelWorkflowId } from '@lostgradient/bureau';
import type { GenerateContext } from '@lostgradient/operative';
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { KEYS, type RemoteWorker } from '@lostgradient/weft';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  barrier,
  newKey,
  pluck,
  SharedStorage,
  type Peer,
} from './worker-enrollment.test-support.ts';
import { again, PAST_A_LEASE, withTicks } from './worker-hosts.test-support.ts';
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

const LOST =
  'The provider may have answered this, but the answer was lost. Trying again may be charged again.';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

/** Storage that holds the read of whose work is in a run, while a test says so. */
class HoldsPeople extends SharedStorage {
  people: ReturnType<typeof barrier> | undefined;

  override async get(key: string): Promise<Uint8Array | null> {
    const { people } = this;
    if (people !== undefined && key.startsWith('bureau-run-contributors:v1:')) {
      this.people = undefined;
      await people.pause();
    }
    return super.get(key);
  }
}

/** Storage that holds the write which starts a `model` workflow, while a test says so. */
class HoldsStarts extends SharedStorage {
  start: ReturnType<typeof barrier> | undefined;
  /** How many held writes were made in the end. */
  started = 0;

  async #pass(operations: readonly { readonly type: string; readonly key: string }[]) {
    const { start } = this;
    if (
      start === undefined ||
      !operations.some(({ type, key }) => type === 'put' && key.startsWith(KEYS.workflow('model:')))
    )
      return false;
    this.start = undefined;
    await start.pause();
    return true;
  }

  override async batch(...parameters: Parameters<SharedStorage['batch']>): Promise<void> {
    const held = await this.#pass(parameters[0]);
    await super.batch(...parameters);
    if (held) this.started += 1;
  }

  override async conditionalBatch(
    ...parameters: Parameters<SharedStorage['conditionalBatch']>
  ): Promise<boolean> {
    const held = await this.#pass(parameters[1]);
    const written = await super.conditionalBatch(...parameters);
    if (held && written) this.started += 1;
    return written;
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

/** Gives a closed host another secret to sign with, so it can prove no step that was sent before. */
const newSecret = (world: Ticking): Promise<void> =>
  writeFile(
    join(world.home, 'secrets', 'delegation-secret'),
    `${crypto.randomUUID()}${crypto.randomUUID()}`,
  );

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
 * then, runs `whileStopping`, closes, runs `whileClosed`, and starts again.
 */
async function queuedOver(
  world: Ticking,
  own: Peer,
  whileStopping?: (run: string) => Promise<unknown>,
  whileClosed?: (run: string) => Promise<void>,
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
  const restarted = again(world, async () => whileClosed?.(run));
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

/** Waits until nothing in the storage holds `words`. */
const gone = (world: ModelWorld, words: string) =>
  waitUntil(
    async () => {
      const keys = await holding(world, words);
      return keys.length === 0;
    },
    { message: `"${words}" to be gone` },
  );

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
    // A step that another dispatcher sent is taken as it is, so its tag is the one worth copying.
    await again(world);

    // The next run waits for its Worker, and the program is first with a request of its own. It
    // copies every tag of the step that was sent before the restart.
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

  test('which the host it stops at leaves to the next start', async () => {
    const world = await opened();
    const own = await pairedAt(world);
    const run = await queuedOver(world, own, async (id) => {
      await world.host().bureau.tasks.cancel(id);
      // The step is told that something changed, and it had time to look.
      world.steps().changed();
      await quietFor(100);
      expect(await stepOf(world, id)).toMatchObject({ status: 'running' });
    });
    await waitUntil(
      async () => {
        const step = await stepOf(world, run);
        return step?.status === 'cancelled';
      },
      { message: 'the next start to end the step' },
    );
  });

  test('canceled as its host stops, whose secret is another one at the next start', async () => {
    const world = await opened();
    const own = await pairedAt(world);
    const run = await queuedOver(
      world,
      own,
      (id) => world.host().bureau.tasks.cancel(id),
      () => newSecret(world),
    );
    const { calls } = await connected(world, own);
    await answersAnother(world, own, calls);
    expect(calls).toHaveLength(1);
    expect(await stepOf(world, run)).toMatchObject({ status: 'cancelled' });
  });

  test('gone while its host was closed, whose secret is another one at the next start', async () => {
    const storage = new SharedStorage();
    const world = await opened({ storage });
    const own = await pairedAt(world);
    const run = await queuedOver(world, own, undefined, async (id) => {
      await newSecret(world);
      await storage.delete(KEYS.workflow(id));
    });
    const { calls } = await connected(world, own);
    await answersAnother(world, own, calls);
    expect(calls).toHaveLength(1);
    expect(await stepOf(world, run)).toBeNull();
  });

  test('canceled at A as the claim it makes for B’s step is about to be written', async () => {
    const { a, b, own, calls, claim, run } = await queuedAtB();
    // A has read that the run goes on. B is closed, so nothing ends its step before the write.
    let entered = false;
    void claim.entered.then(() => (entered = true));
    await waitUntil(
      () => {
        a.tick(60_000);
        return entered;
      },
      { message: 'A to claim the task' },
    );
    await b.host().close();
    await a.host().bureau.tasks.cancel(run);
    expect(await stepOf(a, run)).toMatchObject({ status: 'running' });
    claim.release();
    await answersAnother(a, own, calls);
    expect(calls).toHaveLength(1);
    expect(await stepOf(a, run)).toMatchObject({ status: 'cancelled' });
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

describe('each check before a step is sent', () => {
  test('a host that is stopping starts nothing, and its next start answers once', async () => {
    const world = await opened();
    const own = await pairedAt(world);
    const read = world.seams.hold('read', 'presence:');
    cleanups.push(read.release);
    const run = await world.ask();
    await read.entered;
    world.steps().stop();
    read.release();
    const { calls, worker } = await connected(world, own);
    // The step is told that something changed, and it had time to look.
    world.steps().changed();
    await quietFor(100);
    expect(await stepOf(world, run)).toBeNull();
    await again(world);
    await back(worker);
    expect(await world.ending(run)).toEqual({ status: 'completed', content: 'Four.' });
    expect(calls).toHaveLength(1);
  });

  test('a run canceled at A while its step waits at B starts nothing', async () => {
    const { a, b } = await pair(new SharedStorage());
    const own = await pairedAt(a, b);
    const read = b.seams.hold('read', 'presence:');
    cleanups.push(read.release);
    const run = await b.ask();
    await read.entered;
    read.release();
    await a.host().bureau.tasks.cancel(run);
    const { calls } = await connected(a, own);
    b.tick(10_000);
    await quietFor(100);
    expect(await stepOf(b, run)).toBeNull();
    await answersAnother(a, own, calls);
    expect(calls).toHaveLength(1);
  });

  test('a run canceled at A ends its queued step at B, with no Worker anywhere', async () => {
    const { a, b } = await pair(new SharedStorage());
    const own = await pairedAt(a, b);
    const claim = a.seams.hold('guarded', 'pairing:');
    cleanups.push(claim.release);
    const { worker } = await connected(a, own);
    const run = await b.ask();
    await taskIn(b, run, 'queued');
    worker[Symbol.dispose]();
    await a.host().bureau.tasks.cancel(run);
    await waitUntil(
      async () => {
        b.tick(10_000);
        const step = await stepOf(b, run);
        return step?.status === 'cancelled';
      },
      { message: 'B to end the step' },
    );
    expect(await tasksOf(b, run)).toMatchObject([{ state: 'terminal' }]);
    // B notices that its run ended at A only by a check it makes every five seconds, and doesn't
    // close before that. The test makes the check now, in place of that wait.
    await b.host().engine.runMaintenance();
  });

  test('a Worker paired again during the last checks is not sent the step', async () => {
    const storage = new HoldsPeople();
    const world = await opened({ storage });
    const own = await pairedAt(world);
    const { calls } = await connected(world, own);
    // The step has read the old pairing and what the Worker offers. Only its last check is left to
    // see the new one.
    const presence = world.seams.hold('read', 'presence:');
    cleanups.push(presence.release);
    const run = await world.ask();
    await presence.entered;
    const people = barrier();
    cleanups.push(people.release);
    storage.people = people;
    presence.release();
    await people.entered;
    expect(await pluck(own.rotate(newKey()), 'json')).toEqual({ ok: true });
    people.release();
    expect(await world.ending(run)).toMatchObject({
      error: 'This Worker was paired again. Run the agent again.',
    });
    expect(await stepOf(world, run)).toBeNull();
    expect(calls).toEqual([]);
  });

  test('a step that can’t be read once, right after its start, is read again', async () => {
    const world = await opened();
    const own = await pairedAt(world);
    const { engine } = world.host();
    const read = engine.get.bind(engine);
    let started = false;
    let failures = 0;
    const get = spyOn(engine, 'get').mockImplementation(async (id: string) => {
      const state = await read(id);
      if (!id.startsWith('model:') || state === null || failures > 0) return state;
      started = true;
      failures += 1;
      throw new Error('The planted read failure.');
    });
    cleanups.push(() => get.mockRestore());
    const { calls } = await connected(world, own);
    const run = await world.ask();
    await waitUntil(() => started);
    world.tick(10_000);
    expect(await world.ending(run)).toEqual({ status: 'completed', content: 'Four.' });
    expect(calls).toHaveLength(1);
  });

  test('a cap on the output is named as dropped, and never sent', async () => {
    const world = await opened();
    const own = await pairedAt(world);
    const { calls } = await connected(world, own);
    const answers: unknown[] = [];
    // No identifier in the request is likely to hold these digits.
    let cap: number | undefined = 987_654_321;
    world.around(async (context, step) => {
      const answer = await step({ ...context, maximumTokens: cap });
      answers.push(answer.metadata?.['droppedParameters']);
      return answer;
    });
    await world.ending(await world.ask('With a cap?'));
    cap = undefined;
    await world.ending(await world.ask('Without one?'));
    expect(answers).toEqual([['maximumTokens'], undefined]);
    expect(JSON.stringify(calls.map(({ task }) => task))).not.toContain('987654321');
  });
});

/**
 * A run is compared by its owner of record, and not by how it began (COR-3664). A member's key is
 * that member. A key issued on a one-person install owns its runs itself, so they are somebody
 * else's. A caller that needs no key there is the person at the computer.
 */
describe('a run that an API key or an A2A caller sets off', () => {
  const NOT_PAIRED = "This Worker isn't paired.";
  const exposed = { host: { a2aAgents: ['personal'] } };

  async function post(world: ModelWorld, path: string, method: string, params: object, key = '') {
    const { url } = world.host();
    const response = await fetch(new URL(path, url), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'A2A-Version': '1.0',
        ...(key === '' ? { origin: url.origin } : { 'x-api-key': key }),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const answered = (await response.json()) as { result?: Record<string, unknown> };
    expect(answered).toHaveProperty('result');
    return answered.result!;
  }

  /** A run of the agent that a caller with `key`, or with none, starts over A2A. */
  async function sentOverA2A(world: ModelWorld, key?: string): Promise<string> {
    const message = {
      messageId: crypto.randomUUID(),
      role: 'ROLE_USER',
      parts: [{ text: 'Hello?' }],
    };
    const configuration = { returnImmediately: true };
    const sent = await post(
      world,
      '/bureau/a2a/personal',
      'SendMessage',
      { message, configuration },
      key,
    );
    return (sent['task'] as { id: string }).id;
  }

  const startedBy = (world: ModelWorld, run: string) =>
    world.host().bureau.internals.runStarter(run);

  test('without a key on a one-person install, it is the person’s and is answered', async () => {
    const world = await opened(exposed);
    const own = await pairedAt(world);
    const { calls } = await connected(world, own);
    const run = await sentOverA2A(world);
    expect(await world.ending(run)).toEqual({ status: 'completed', content: 'Four.' });
    expect(await startedBy(world, run)).toBe('a2a');
    expect(calls).toHaveLength(1);
  });

  test('with a key issued on a one-person install, it is the key’s and is refused', async () => {
    const world = await opened(exposed);
    const own = await pairedAt(world);
    const { calls } = await connected(world, own);
    const issued = await post(world, '/host/api-keys/jsonrpc', 'api.keys.issue', {
      subject: 'a2a',
      label: 'A client',
      scopes: ['bureau.assets:read', 'bureau.assets:write'],
    });
    const run = await sentOverA2A(world, issued['secret'] as string);
    expect(await world.ending(run)).toEqual({ status: 'completed', error: NOT_PAIRED });
    expect(await startedBy(world, run)).toBe('api-key');
    expect(world.codes).toEqual(['worker-not-paired']);
    expect(await tasksOf(world, run)).toEqual([]);
    expect(calls).toEqual([]);
  });

  test('with a member’s key, it is that member’s: answered for who paired the Worker only', async () => {
    const world = await opened({ ...exposed, solo: false });
    const own = await pairedPeer(world, 'admin');
    world.choose(own);
    const { calls } = await connected(world, own);
    const mine = await sentOverA2A(world, 'admin');
    expect(await world.ending(mine)).toEqual({ status: 'completed', content: 'Four.' });
    expect(await startedBy(world, mine)).toBe('api-key');
    expect(calls).toHaveLength(1);

    const theirs = await sentOverA2A(world, 'other-admin');
    expect(await world.ending(theirs)).toEqual({ status: 'completed', error: NOT_PAIRED });
    expect(world.codes).toEqual(['worker-not-paired']);
    expect(calls).toHaveLength(1);
  });
});

describe('a store that refuses a value for its size', () => {
  /** Refuses every value over `limit` bytes, as a store with a limit does. */
  class Limited extends SharedStorage {
    limit = Number.POSITIVE_INFINITY;
    refused = 0;

    override async conditionalBatch(
      ...parameters: Parameters<SharedStorage['conditionalBatch']>
    ): Promise<boolean> {
      if (parameters[1].some((each) => each.type === 'put' && each.value.length > this.limit)) {
        this.refused += 1;
        throw new Error('The planted value is too large.');
      }
      return super.conditionalBatch(...parameters);
    }
  }

  test('a question it refuses is never sent, and the step fails', async () => {
    const storage = new Limited();
    const world = await opened({ storage });
    const own = await pairedAt(world);
    const { calls } = await connected(world, own);
    const last = world.seams.hold('read', 'presence:');
    cleanups.push(last.release);
    const run = await world.ask('A long question. '.repeat(2000));
    await last.entered;
    storage.limit = 30_000;
    last.release();
    await waitUntil(() => storage.refused > 0);
    storage.limit = Number.POSITIVE_INFINITY;
    expect(await world.ending(run)).toMatchObject({ error: expect.any(String) });
    expect(await stepOf(world, run)).toBeNull();
    expect(calls).toEqual([]);
  });

  // The peer does as the shipped Worker, which `worker-model-step.integration.test.ts` shows. Offered
  // the operation again it calls nobody: it gives the answer it kept, and once it has restarted and
  // kept none, it says that the call may have been sent.
  test('an answer it refuses is offered until the Worker restarts, and is asked for once', async () => {
    const storage = new Limited();
    const world = await opened({ storage });
    const own = await pairedAt(world);
    let restarted = false;
    const { calls } = await connected(world, own, async () => {
      if (restarted) return { status: 'ambiguous', dispatched: true };
      storage.limit = 30_000;
      return completed('A long answer. '.repeat(4000));
    });
    const run = await world.ask();
    // The task is offered again each time its lease has run out.
    const now = Date.now;
    const later = spyOn(Date, 'now').mockImplementation(
      () => now() + storage.refused * PAST_A_LEASE,
    );
    cleanups.push(() => later.mockRestore());
    await waitUntil(
      () => {
        world.tick(60_000);
        return storage.refused >= 3;
      },
      { message: 'the answer to be refused after several leases' },
    );
    expect(await stepOf(world, run)).toMatchObject({ status: 'running' });
    restarted = true;
    await waitUntil(
      async () => {
        world.tick(60_000);
        const step = await stepOf(world, run);
        return step?.status === 'completed';
      },
      { message: 'the step to end' },
    );
    expect(await world.ending(run)).toEqual({ status: 'completed', error: LOST });
    expect(world.codes).toEqual(['ambiguous']);
    expect(new Set(calls.map(({ operationId }) => operationId)).size).toBe(1);
  });
});

describe('a task whose time is over keeps nothing of its steps', () => {
  const PAST_RETENTION = 31 * 24 * 60 * 60 * 1000;

  test('after a restart', async () => {
    const world = await opened();
    const own = await pairedAt(world);
    await connected(world, own);
    const run = await world.ask();
    await world.ending(run);
    await again(world);
    expect(await stepOf(world, run)).toMatchObject({ status: 'completed' });
    world.clock.advance(PAST_RETENTION);
    await world.host().bureau.maintain();
    expect(await stepOf(world, run)).toBeNull();
    expect(await tasksOf(world, run)).toEqual([]);
  });

  test('for a child run', async () => {
    const world = await opened();
    const own = await pairedAt(world);
    await connected(world, own);
    const parent = await world.ask();
    const dispatched = await world.host().bureau.children.dispatch({
      parentRunId: parent,
      agentName: 'personal',
      input: 'And for the child?',
    });
    if (dispatched.outcome !== 'started') throw new Error('The child did not start.');
    const { childRunId } = dispatched.child;
    await waitUntil(
      async () => {
        const step = await stepOf(world, childRunId);
        return step?.status === 'completed';
      },
      { message: 'the child to be answered' },
    );
    for (const run of [parent, childRunId])
      expect(await world.ending(run)).toEqual({ status: 'completed', content: 'Four.' });
    world.clock.advance(PAST_RETENTION);
    await world.host().bureau.maintain();
    for (const run of [parent, childRunId]) expect(await stepOf(world, run)).toBeNull();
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
    await gone(world, QUESTION);
    await answersAnother(world, own, calls);
    expect(calls).toHaveLength(1);
    expect(await holding(world, QUESTION)).toEqual([]);
  });

  test('before the step’s start is written, with no Worker left to take it', async () => {
    const storage = new HoldsStarts();
    const world = await opened({ storage });
    const own = await pairedAt(world);
    const { worker, calls } = await connected(world, own);
    const start = barrier();
    cleanups.push(start.release);
    storage.start = start;
    const run = await world.ask(words);
    await start.entered;
    // Were the Worker still there, the check of its claim would remove the step too.
    worker[Symbol.dispose]();
    await waitUntil(
      async () => {
        const listed = await world.list('local');
        return listed.every(({ presence }) => presence?.state !== 'connected');
      },
      { message: 'the host to see the Worker leave' },
    );
    const { contextId } = (await world.host().bureau.tasks.get(run))!;
    // Everything the deletion removes is gone before the start is stored.
    await world.host().bureau.contexts.delete(contextId);
    await gone(world, QUESTION);
    start.release();
    await waitUntil(() => storage.started > 0, { message: 'the start to be stored' });
    // The renewal of the lease, and not the maintenance, which would remove it too in the end.
    world.tick(10_000);
    await gone(world, QUESTION);
    expect(calls).toEqual([]);
  });

  test('at A, while the step at B waits for its Worker', async () => {
    const { a, b } = await pair(new SharedStorage());
    const own = await pairedAt(a, b);
    const presence = b.seams.hold('read', 'presence:');
    cleanups.push(presence.release);
    // B's Bureau looks for each run it has whether the run's chat is there still.
    const { run, tick } = await withTicks(async () => {
      const started = await b.ask(words);
      await presence.entered;
      return { run: started };
    });
    const { contextId } = (await a.host().bureau.tasks.get(run))!;
    await a.host().bureau.contexts.delete(contextId);
    presence.release();
    // B's own Bureau ends the run, though no Worker comes.
    await waitUntil(
      async () => {
        b.tick(60_000);
        tick(2_000);
        const state = await b.host().engine.get(run);
        return state === null || state.status !== 'running';
      },
      { message: 'the run at B to be over' },
    );
    expect(await stepOf(b, run)).toBeNull();
    const { calls } = await connected(a, own);
    await answersAnother(a, own, calls);
    expect(calls).toHaveLength(1);
    expect(await tasksOf(a, run)).toEqual([]);
  });

  test('at A, while the step at B makes its last check', async () => {
    const { a, b } = await pair(new SharedStorage());
    const own = await pairedAt(a, b);
    const { calls } = await connected(a, own);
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
    expect(calls).toHaveLength(1);
    await waitUntil(
      async () => {
        b.tick(60_000);
        const state = await b.host().engine.get(run);
        return state === null || state.status !== 'running';
      },
      { message: 'the run at B to be over' },
    );
    expect(await stepOf(b, run)).toBeNull();
    expect(await tasksOf(a, run)).toEqual([]);
    // A deletion finishes for a run at another host once that run is over, as for any provider.
    await a.host().bureau.maintain();
    await gone(a, QUESTION);
  });
});
