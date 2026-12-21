import { describe, expect, test } from 'bun:test';

import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { SAMPLE_NOW_MILLISECONDS } from '~/fixtures/sample-now.ts';
import { installCaptureDate, offsetDate } from './e2e/capture-date.ts';
import {
  createCodexHostHome,
  createThawableClock,
  fixtureEngineClock,
  sampleWorldSeedClock,
} from './e2e/capture-host-clock.ts';

describe('the end-to-end host clocks (COR-3148)', () => {
  test('the fixture engine reads the sample world in a capture, whenever the host booted', () => {
    let real = 1_000_000_000_000;
    const first = fixtureEngineClock(true, () => real);
    expect(first()).toBe(SAMPLE_NOW_MILLISECONDS - 2 * 60_000);
    real += 987_654_321;
    const second = fixtureEngineClock(true, () => real);
    expect(second()).toBe(SAMPLE_NOW_MILLISECONDS - 2 * 60_000);
    real += 5_000;
    expect(second()).toBe(SAMPLE_NOW_MILLISECONDS - 2 * 60_000 + 5_000);
  });

  test('outside a capture the fixture engine and the seed keep the real clock', () => {
    const real = () => 42;
    expect(fixtureEngineClock(false, real)).toBe(real);
    expect(sampleWorldSeedClock(false)).toBeUndefined();
  });

  test('a thawable clock stands still until it is thawed, then runs on from where it stood', () => {
    let real = 5_000;
    const clock = createThawableClock(() => real);
    real += 700;
    expect(clock.now()).toBe(5_000);
    real += 300;
    clock.thaw();
    expect(clock.now()).toBe(5_000);
    real += 40;
    expect(clock.now()).toBe(5_040);
    clock.thaw();
    real += 10;
    expect(clock.now()).toBe(5_050);
  });
});

describe('the Chat host in a capture (COR-3319)', () => {
  test('the capture Date moves every no-argument reading, whichever clock default reads it', () => {
    const offset = 86_400_000;
    const moved = offsetDate(Date, offset);
    const before = Date.now();
    expect(moved.now() - before).toBeGreaterThanOrEqual(offset);
    expect(new moved().getTime() - before).toBeGreaterThanOrEqual(offset);
    expect(new moved().toISOString().slice(0, 4)).toBe(
      new Date(Date.now() + offset).toISOString().slice(0, 4),
    );
    expect(typeof moved()).toBe('string');
    expect(new moved(5).getTime()).toBe(5);
    expect(new moved('2026-11-02T10:46:00-06:00').getTime()).toBe(SAMPLE_NOW_MILLISECONDS);
    expect(new moved() instanceof Date).toBe(true);
    expect(moved.parse('2026-11-02T10:46:00-06:00')).toBe(SAMPLE_NOW_MILLISECONDS);
  });

  test('an ordinary run leaves the global Date alone', () => {
    const original = globalThis.Date;
    installCaptureDate(false);
    expect(globalThis.Date).toBe(original);
  });

  test('the Codex host folder is as long as the temporary one it replaces', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'capture-host-clock-'));
    try {
      const fixed = await createCodexHostHome(parent, false, true);
      const restartable = await createCodexHostHome(parent, true, true);
      const ordinary = await createCodexHostHome(parent, false, false);
      expect(basename(fixed)).toHaveLength(basename(ordinary).length);
      expect(basename(restartable)).toHaveLength(basename(ordinary).length);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  test('two boots of the Codex host name their folder the same, and an ordinary run does not', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'capture-host-clock-'));
    try {
      const first = await createCodexHostHome(parent, false, true);
      await writeFile(join(first, 'left-behind'), 'a previous boot');
      const second = await createCodexHostHome(parent, false, true);
      expect(second).toBe(first);
      expect(await readdir(second)).toEqual([]);
      expect(await createCodexHostHome(parent, true, true)).not.toBe(first);
      const ordinary = await createCodexHostHome(parent, false, false);
      expect(ordinary).not.toBe(first);
      expect(await createCodexHostHome(parent, false, false)).not.toBe(ordinary);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });
});
