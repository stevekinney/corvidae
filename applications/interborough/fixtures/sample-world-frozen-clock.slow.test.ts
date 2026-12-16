import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createThawableClock } from '../tests/e2e/capture-host-clock.ts';
import { seedSampleWorld } from './sample-world-seed.ts';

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
