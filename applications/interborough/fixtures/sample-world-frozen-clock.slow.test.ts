import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createThawableClock } from '../tests/e2e/capture-host-clock.ts';
import { SAMPLE_NOW_MILLISECONDS } from './sample-now.ts';
import { seedSampleWorld } from './sample-world-seed.ts';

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

/** The audit keys of one seeding on a real clock that stands still while it seeds (COR-3148). */
async function auditKeys(): Promise<string[]> {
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
      return body
        .trim()
        .split('\n')
        .map((line) => (JSON.parse(line) as { key: string }).key);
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

test('a frozen seed stamps a start before the missed runs it finds, and the same keys every time', async () => {
  const first = await auditKeys();
  const second = await auditKeys();
  expect(second).toEqual(first);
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
