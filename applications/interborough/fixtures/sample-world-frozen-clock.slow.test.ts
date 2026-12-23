import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  chatReads,
  instantsOf,
  sendMessage,
} from '../src/host/e2e-chat-host-times.test-support.ts';
import { happenedOfRun } from '../src/routes/workflows/runs/run-happened.ts';
import { createThawableClock } from '../tests/e2e/capture-host-clock.ts';
import { SAMPLE_NOW_MILLISECONDS } from './sample-now.ts';
import { bureauCall } from './sample-world-host.ts';
import { SAMPLE_WORLD_THREADS } from './sample-world-records.ts';
import { SAMPLE_WORLD_CHATS, SAMPLE_WORLD_TIMES, seedSampleWorld } from './sample-world-seed.ts';

/** The `emittedAtMs` of every fleet event the host replays, read up to the end of its replay. */
async function replayedFleetTimes(url: URL): Promise<number[]> {
  const controller = new AbortController();
  const response = await fetch(new URL('/v1/events/sse', url), {
    headers: { accept: 'text/event-stream' },
    signal: controller.signal,
  });
  const reader = response.body?.getReader();
  if (reader === undefined) throw new Error('The fleet feed has no body.');
  const decoder = new TextDecoder();
  const times: number[] = [];
  let pending = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error('The fleet feed ended before its replay completed.');
      pending += decoder.decode(chunk.value, { stream: true });
      const frames = pending.split('\n\n');
      pending = frames.pop() ?? '';
      for (const frame of frames) {
        const lines = frame.split('\n');
        const data = lines.find((line) => line.startsWith('data:'));
        if (data === undefined) continue;
        const parsed = JSON.parse(data.slice('data:'.length)) as {
          emittedAtMs: number;
          replayComplete?: boolean;
        };
        // A heartbeat ping carries the real time, not a fleet event's; only its marker counts.
        if (lines.includes('event: ping')) {
          if (parsed.replayComplete === true) return times;
          continue;
        }
        times.push(parsed.emittedAtMs);
      }
    }
  } finally {
    controller.abort();
  }
}

/** A chat as the chat list and Home read it: they order chats by `updatedAt`, the newest first. */
interface ListedChat {
  readonly id: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * Each step "What happened" lists after the start of the run waiting to refund order 4471, with how
 * long after that start the page says it came: nothing, for a step stamped before the run began.
 */
async function refundSteps(
  host: Parameters<typeof bureauCall>[0],
  runId: string,
): Promise<[title: string, offset: number | undefined][]> {
  const { createdAt } = await bureauCall<{ createdAt: string }>(host, 'bureau.tasks.get', {
    taskId: runId,
  });
  const thread = await fetch(
    new URL(`/bureau/ag-ui/threads/${SAMPLE_WORLD_CHATS.refund.threadId}/messages`, host.url),
  );
  const { messages } = (await thread.json()) as { messages: unknown[] };
  return happenedOfRun({
    runId,
    messages,
    startedAt: Date.parse(createdAt),
    waiting: 'approval',
    over: false,
  })
    .slice(1)
    .map(({ title, offsetMilliseconds }) => [title, offsetMilliseconds]);
}

/** What {@link boot} reads of one seeding. */
interface Boot {
  readonly keys: string[];
  readonly chats: ListedChat[];
  readonly shown: string[];
  readonly steps: Awaited<ReturnType<typeof refundSteps>>;
}

/**
 * One seeding on a real clock that stands still while it seeds and runs again after: its audit keys
 * (COR-3148), its chats in the order they are listed, every time its chats show, one of them
 * started after the seed, and the steps of the run waiting to refund order 4471 (COR-3319).
 */
async function boot(): Promise<Boot> {
  const root = await mkdtemp(join(tmpdir(), 'sample-world-frozen-clock-'));
  try {
    const clock = createThawableClock();
    const world = await seedSampleWorld(join(root, 'home'), {
      ownership: { root, owner: join(import.meta.dir, '../../..') },
      realNow: clock.now,
    });
    clock.thaw();
    try {
      const response = await fetch(
        new URL('/v1/storage?limit=10000&prefix=audit%3Av1%3A', world.host.url),
      );
      const body = await response.text();
      const keys = body
        .trim()
        .split('\n')
        .map((line) => (JSON.parse(line) as { key: string }).key);
      const { contexts: chats } = await bureauCall<{ contexts: ListedChat[] }>(
        world.host,
        'bureau.contexts.list',
      );
      const threads = [...Object.values(SAMPLE_WORLD_THREADS), 'after-the-seed'];
      const instants = instantsOf(
        await sendMessage(world.host, 'assistant', 'after-the-seed', 'hello'),
        'after-the-seed event',
      );
      for (const thread of threads) {
        instants.push(...instantsOf(await chatReads(world.host, thread), thread));
      }
      const shown = instants.map(([path, instant]) => `${path} ${new Date(instant).toISOString()}`);
      const steps = await refundSteps(world.host, world.runs.refund4471);
      return { keys, chats, shown: [...new Set(shown)].toSorted(), steps };
    } finally {
      await world.host.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('a frozen seed stamps every fleet event with the story clock, never the real time (COR-3308)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sample-world-fleet-clock-'));
  try {
    const clock = createThawableClock();
    const world = await seedSampleWorld(join(root, 'home'), {
      ownership: { root, owner: join(import.meta.dir, '../../..') },
      realNow: clock.now,
    });
    try {
      // Read before thawing, so a late event cannot read past the instant the story is held at.
      const times = await replayedFleetTimes(new URL(world.host.url));
      clock.thaw();
      expect(times.length).toBeGreaterThan(0);
      expect(Math.max(...times)).toBeLessThanOrEqual(SAMPLE_NOW_MILLISECONDS);
    } finally {
      await world.host.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 280_000);

test('a frozen seed stamps a start before the missed runs it finds, and the same keys and chat times every time', async () => {
  const { keys: first, chats, shown, steps } = await boot();
  const second = await boot();
  expect(second.keys).toEqual(first);
  // No two chats share a last activity, so nothing but the story decides their order: the release
  // question that waits on you is above the chat the Demo plugin holds, both at 9:46 AM.
  const { release, releaseHelper } = SAMPLE_WORLD_CHATS;
  const morning: string[] = [release.threadId, releaseHelper.threadId];
  expect(new Set(chats.map(({ updatedAt }) => updatedAt)).size).toBe(chats.length);
  expect(chats.map(({ id }) => id).filter((id) => morning.includes(id))).toEqual(morning);
  expect(second.chats).toEqual(chats);
  // The billing chat's details say it started when it was asked, a minute before it was stopped.
  const minute = (time: string | number | undefined): string =>
    new Date(time ?? Number.NaN).toISOString().slice(0, 16);
  const billing = chats.find(({ id }) => id === SAMPLE_WORLD_THREADS.billing);
  expect(minute(billing?.createdAt)).toBe(minute(SAMPLE_WORLD_TIMES.billingAsked));
  expect(minute(billing?.updatedAt)).toBe(minute(SAMPLE_WORLD_TIMES.billingStopped));
  // What a chat shows is the same on both, the chat begun once real time ran again included.
  expect(shown.filter((line) => line.startsWith('after-the-seed')).length).toBeGreaterThan(3);
  expect(second.shown).toEqual(shown);
  // The refund's lookup begins in its run's first instant, never before it, so the run page can say
  // when: "+0 s".
  expect(steps.at(0)).toEqual(['Lookup order 4471', 0]);
  expect(second.steps).toEqual(steps);
  // Recent activity lists the missed runs a start noticed above "Server started", so the start's
  // record is the older of the two, never tied with it.
  const instant = (key: string): number => Number(key.split(':')[2]);
  const missed = first.filter((key) => key.includes(':schedule:'));
  const started = first.filter((key) => key.endsWith(':host'));
  const lastMissed = missed.at(-1);
  const lastStarted = started.at(-1);
  expect(lastMissed).toBeDefined();
  expect(lastStarted).toBeDefined();
  expect(instant(lastMissed ?? '')).toBeGreaterThan(instant(lastStarted ?? ''));
}, 280_000);
