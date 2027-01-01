/**
 * COR-3671: what a host tells the pages that show a run about its wait for a Worker. They ask on no
 * timer while they hear the host, so each change of what a read would say is one event, which names
 * the run and nothing else, and nothing else is one.
 */
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, expect, test } from 'bun:test';

import { barrier, SharedStorage, type Peer } from './worker-enrollment.test-support.ts';
import { movedTo, withTicks } from './worker-hosts.test-support.ts';
import {
  completed,
  modelWorker,
  modelWorld,
  taskIn,
  type Call,
  type ModelWorld,
} from './worker-model-step.test-support.ts';
import { pairedPeer } from './worker-presence.test-support.ts';
import {
  ask,
  createTurns,
  RENEWAL,
  shown,
  TURNS,
  waitingFor,
} from './worker-waiting.test-support.ts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

async function opened(options: Parameters<typeof modelWorld>[0] = {}) {
  const turns = createTurns();
  const world = await withTicks(() => modelWorld({ timers: turns.timers, ...options }));
  cleanups.push(world.close);
  return Object.assign(world, { turns });
}

async function connected(world: ModelWorld, own: Peer, answer?: (call: Call) => Promise<unknown>) {
  const held = await modelWorker(world, own, answer, { concurrency: 1 });
  cleanups.push(() => held.worker[Symbol.dispose]());
  return held;
}

/** What the feed of a host holds of the waits of `run`. */
async function told(world: ModelWorld, run: string): Promise<unknown[]> {
  const found: unknown[] = [];
  for await (const envelope of world.host().bureau.internals.eventFeed.feed.replay()) {
    const { kind, payload } = envelope as { kind: string; payload: { runId?: string } };
    if (kind === 'run.wait-changed' && payload.runId === run) found.push(payload);
  }
  return found;
}

/** The first of them for `run`, over the stream that the pages of a one-person host hear. */
async function heard(world: ModelWorld, run: string): Promise<unknown> {
  const { bureau, url } = world.host();
  const path = `/bureau/v1/subscriptions/bureau.events?bureauId=${bureau.id}&kinds=run.wait-changed`;
  const response = await fetch(new URL(path, url), { headers: { accept: 'text/event-stream' } });
  const decoder = new TextDecoder();
  let text = '';
  // The stream goes on for as long as the host does, so it is left once it told of the run.
  for await (const chunk of response.body!) {
    text += decoder.decode(chunk, { stream: true });
    const whole = text.split('\n').slice(0, -1);
    const line = whole.find((each) => each.startsWith('data:') && each.includes(run));
    if (line !== undefined) return JSON.parse(line.slice('data:'.length));
  }
  throw new Error(`The stream ended: ${response.status} ${text}`);
}

/** Waits until there are `count` of them, and proves that the next look adds none. */
async function toldTimes(world: Awaited<ReturnType<typeof opened>>, run: string, count: number) {
  await waitUntil(
    async () => {
      const events = await told(world, run);
      return events.length >= count;
    },
    { message: `${count} changes of the wait to be told` },
  );
  // The host looks again, and had time to.
  world.tick(RENEWAL);
  await quietFor(50);
  const events = await told(world, run);
  expect(events).toEqual(Array.from({ length: count }, () => ({ runId: run })));
}

/** The Worker holds the task of one run, and that of another is queued behind it. */
async function busy(world: Awaited<ReturnType<typeof opened>>, own: Peer) {
  const answer = barrier();
  cleanups.push(answer.release);
  const held = await connected(world, own, async () => {
    await answer.pause();
    return completed();
  });
  const first = await world.ask();
  await answer.entered;
  const run = await world.ask('And this?');
  await taskIn(world, run, 'queued');
  return { ...held, answer, first, run };
}

test('each change is told once: other work, a drain, its leaving, and that it took the step', async () => {
  const world = await opened();
  const own = await pairedPeer(world, 'local', 'Studio desktop');
  world.choose(own);
  const { worker, answer, run } = await busy(world, own);
  await waitingFor(world, run, 'worker-busy');
  await toldTimes(world, run, 1);
  expect(await heard(world, run)).toMatchObject({
    kind: 'run.wait-changed',
    payload: { runId: run },
  });

  await ask(world, 'weft.workers.drain', { workerId: own.installationId });
  world.tick(RENEWAL);
  await toldTimes(world, run, 2);
  await ask(world, 'weft.workers.resume', { workerId: own.installationId });
  world.tick(RENEWAL);
  await toldTimes(world, run, 3);

  worker[Symbol.dispose]();
  answer.release();
  await waitingFor(world, run, 'worker-offline');
  await toldTimes(world, run, 4);

  const taken = barrier();
  cleanups.push(taken.release);
  await connected(world, own, async () => {
    await taken.pause();
    return completed();
  });
  await taken.entered;
  await waitUntil(async () => {
    const task = await shown(world, run);
    return task.waiting === undefined;
  });
  const { length: before } = await told(world, run);
  expect(before).toBeGreaterThan(4);
  taken.release();
  expect(await world.ending(run)).toMatchObject({ content: 'Four.' });
  // The wait was over when the Worker took the step, so the answer ends none.
  expect(await told(world, run)).toHaveLength(before);
});

test('the limit and a cancellation each end a wait, which is told too', async () => {
  const world = await opened();
  world.choose(await pairedPeer(world, 'local', 'Studio desktop'));
  const canceled = await world.ask();
  await waitingFor(world, canceled, 'worker-offline');
  await toldTimes(world, canceled, 1);
  await world.host().bureau.tasks.cancel(canceled);
  await toldTimes(world, canceled, 2);

  const expired = await world.ask();
  await waitingFor(world, expired, 'worker-offline');
  await toldTimes(world, expired, 1);
  await world.turns.pass(TURNS);
  await world.ending(expired);
  await toldTimes(world, expired, 2);
});

test('the host that runs the run tells of a Worker at another host, once it renews its lease', async () => {
  const storage = new SharedStorage();
  const a = await opened({ storage });
  const b = await opened({ storage, workspaceId: a.workspaceId });
  const own = await pairedPeer(a, 'local', 'Studio desktop');
  for (const world of [a, b]) world.choose(own);
  const answer = barrier();
  cleanups.push(answer.release);
  const there = await connected(b, await movedTo(b, storage, own), async () => {
    await answer.pause();
    return completed();
  });
  await b.ask();
  await answer.entered;
  const run = await a.ask();
  await waitingFor(a, run, 'worker-busy');
  await toldTimes(a, run, 1);

  there.worker[Symbol.dispose]();
  await waitUntil(async () => {
    a.tick(RENEWAL);
    const events = await told(a, run);
    return events.length > 1;
  });
  expect(await waitingFor(a, run, 'worker-offline')).toContain('Studio desktop');
  // The other host doesn't run it, so it has nothing to say of its wait, to a page or in a read.
  expect(await told(b, run)).toEqual([]);
});
