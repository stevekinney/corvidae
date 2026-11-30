/**
 * The sample world's seed fails loudly, naming the step that failed, and a failed step still
 * closes its session and releases its lease (COR-2632). What the seed leaves behind is not asserted
 * here: every end-to-end boot seeds the sample world (`tests/e2e/e2e-server.ts`), and the showcase
 * specs read it back through the pages, so a seed that breaks fails every end-to-end shard.
 */
import { openLocalBungalow } from '@lostgradient/bungalow';
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { seedSampleWorld } from './sample-world-seed.ts';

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
