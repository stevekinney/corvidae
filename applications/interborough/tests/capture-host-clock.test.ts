import { describe, expect, test } from 'bun:test';

import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SAMPLE_NOW_MILLISECONDS } from '~/fixtures/sample-now.ts';
import {
  captureHostRuntime,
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
  test('two boots on different days stamp the same first instant, and the clock runs on', () => {
    let real = 1_000_000_000_000;
    const first = captureHostRuntime(true, () => real);
    real += 987_654_321;
    const second = captureHostRuntime(true, () => real);
    const start = SAMPLE_NOW_MILLISECONDS - 2 * 60_000;
    expect(first?.clock.now()).toBe(start + 987_654_321);
    expect(second?.clock.now()).toBe(start);
    expect(second?.clock.nowISO()).toBe(new Date(start).toISOString());
    real += 5_000;
    expect(second?.clock.now()).toBe(start + 5_000);
    expect(captureHostRuntime(false)).toBeUndefined();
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
