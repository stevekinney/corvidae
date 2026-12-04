/**
 * The sample world's seed fails loudly, naming the step that failed, and a failed step still
 * closes its session and releases its lease (COR-2632). What the seed leaves behind is not asserted
 * here beyond the ids its records carry (COR-2952): every end-to-end boot seeds the sample world
 * (`tests/e2e/e2e-server.ts`), and the showcase specs read it back through the pages, so a seed that
 * breaks fails every end-to-end shard.
 */
import { openLocalBungalow } from '@lostgradient/bungalow';
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { engineRuns } from './sample-world-host.ts';
import { readSampleWorldRecords } from './sample-world-records.ts';
import { seedSampleWorld } from './sample-world-seed.ts';

const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

/** Seeds the sample world into a home of its own, reads the ids its pages show, and stops its host. */
async function idsOfASeededWorld(): Promise<{
  readonly records: Awaited<ReturnType<typeof readSampleWorldRecords>>;
  readonly engineRunIds: readonly string[];
}> {
  const root = await mkdtemp(join(tmpdir(), 'interborough-sample-world-ids-'));
  try {
    const world = await seedSampleWorld(join(root, 'home'), {
      ownership: { root, owner: join(import.meta.dir, '../../..') },
    });
    try {
      const records = await readSampleWorldRecords(world.host.url.href);
      const runs = await engineRuns(world.host);
      // The Bureau's record of the occurrences a schedule missed is named by the instant it found
      // them (`schedule-tick.ts`), which reads the offset clock after it has run on in real time. Its
      // link in the Runs list carries that instant; no page shows it as text.
      const ids = runs.map((run) => run.id).filter((id) => !id.startsWith('schedule-tick:missed-'));
      return { records, engineRunIds: ids.toSorted() };
    } finally {
      await world.host.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe('the ids the sample world shows (COR-2952)', () => {
  test('are the same each time the world is seeded, unique, and never random', async () => {
    const first = await idsOfASeededWorld();
    const second = await idsOfASeededWorld();
    expect(second.records).toEqual(first.records);
    expect(second.engineRunIds).toEqual(first.engineRunIds);
    const shown = [
      ...Object.values(first.records.runs),
      ...Object.values(first.records.goals),
      ...Object.values(first.records.schedules),
      ...Object.values(first.records.hooks),
      ...Object.values(first.records.reviews),
      first.records.memory,
      ...first.engineRunIds,
    ];
    expect(shown.filter((id) => UUID_PATTERN.test(id))).toEqual([]);
    expect(new Set(first.engineRunIds).size).toBe(first.engineRunIds.length);
    expect(new Set(Object.values(first.records.runs)).size).toBe(4);
  });
});

describe('the steps of the seed (COR-2632)', () => {
  test('rejects with an error that names the step that failed', async () => {
    const failing = await mkdtemp(join(tmpdir(), 'interborough-sample-world-failing-'));
    try {
      const seeded = seedSampleWorld(join(failing, 'home'), {
        ownership: { root: failing, owner: join(import.meta.dir, '../../..') },
        onStep: (step) => {
          if (step === 'Tool runner version 1: starting its host') throw new Error('no host today');
        },
      });
      expect(await throwingRejectionOf(seeded)).toThrow(
        `The sample world's step "Tool runner version 1: starting its host" failed: no host today`,
      );
    } finally {
      await rm(failing, { recursive: true, force: true });
    }
  });

  test('closes the session and releases its lease when reporting its stop fails', async () => {
    const root = await mkdtemp(join(tmpdir(), 'interborough-sample-world-stop-'));
    const target = join(root, 'home');
    try {
      expect(
        await throwingRejectionOf(
          seedSampleWorld(target, {
            ownership: { root, owner: join(import.meta.dir, '../../..') },
            onStep: (name) => {
              if (name === 'Tool runner version 1: stopping its host')
                throw new Error('report failed');
            },
          }),
        ),
      ).toThrow('report failed');
      const reopened = await openLocalBungalow({ name: 'interborough', root: target });
      reopened.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
