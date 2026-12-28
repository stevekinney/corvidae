import { describe, expect, test } from 'bun:test';

import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { SAMPLE_NOW_MILLISECONDS } from '~/fixtures/sample-now.ts';
import { storyDisplayClock } from '~/fixtures/story-display-clock.ts';
import { createOffsetRuntime } from '~/src/host/offset-runtime.ts';
import {
  captureDisplayClock,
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
  test('its display clock holds the sample "now", and there is none outside a capture', () => {
    let real = 1_000_000_000_000;
    expect(captureDisplayClock(false, () => real)).toBeUndefined();
    const clock = captureDisplayClock(true, () => real)!;
    real += 987_654_321;
    expect(clock.now()).toBe(SAMPLE_NOW_MILLISECONDS);
    expect(Date.parse(clock.nowISO())).toBe(SAMPLE_NOW_MILLISECONDS);
  });

  test('a proof that waits for an expiry moves it once, when the real wait is over', () => {
    let real = 0;
    const clock = captureDisplayClock(true, () => real)!;
    clock.moveAfter(20_000, 1_000);
    real = 19_999;
    expect(clock.now()).toBe(SAMPLE_NOW_MILLISECONDS);
    real = 20_000;
    expect(clock.now()).toBe(SAMPLE_NOW_MILLISECONDS + 1_000);
    real = 90_000;
    expect(clock.now()).toBe(SAMPLE_NOW_MILLISECONDS + 1_000);
  });

  test('the sample world’s display clock moves with its story and not with real time', () => {
    let real = 0;
    const seed = createThawableClock(() => real);
    const runtime = createOffsetRuntime(1_000_000, { realNow: seed.now });
    const display = storyDisplayClock(runtime);
    expect(display.now()).toBe(1_000_000);
    runtime.setTime(2_000_000);
    runtime.advance(400);
    expect(display.now()).toBe(2_000_400);
    // The seed is done: the host's own clock runs on, and what a chat shows does not.
    seed.thaw();
    real += 60_000;
    expect(runtime.clock.now()).toBe(2_060_400);
    expect(display.now()).toBe(2_000_400);
  });

  test('the sample world’s display clock reads one instant while real time passes between two reads', () => {
    // A real clock that moves 1 ms on every read, so a reading taken from two of them is off by one.
    let reads = 0;
    const seed = createThawableClock(() => 1_000_000 + reads++);
    const runtime = createOffsetRuntime(0, { realNow: seed.now });
    const display = storyDisplayClock(runtime);
    runtime.setTime(SAMPLE_NOW_MILLISECONDS);
    seed.thaw();
    const threeReads = () => [display.now(), Date.parse(display.nowISO()), display.now()];
    const at = (instant: number) => [instant, instant, instant];

    expect(threeReads()).toEqual(at(SAMPLE_NOW_MILLISECONDS));
    runtime.advance(400);
    expect(threeReads()).toEqual(at(SAMPLE_NOW_MILLISECONDS + 400));
    runtime.setTime(SAMPLE_NOW_MILLISECONDS + 60_000);
    expect(threeReads()).toEqual(at(SAMPLE_NOW_MILLISECONDS + 60_000));
    runtime.hold(SAMPLE_NOW_MILLISECONDS + 120_000);
    expect(threeReads()).toEqual(at(SAMPLE_NOW_MILLISECONDS + 120_000));
    runtime.resume();
    expect(threeReads()).toEqual(at(SAMPLE_NOW_MILLISECONDS + 120_000));
  });

  test('the Codex host folder is as long as the temporary one it replaces', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'capture-host-clock-'));
    try {
      const fixed = await createCodexHostHome(parent, 'fixed', true);
      const restartable = await createCodexHostHome(parent, 'restartable', true);
      const ordinary = await createCodexHostHome(parent, 'fixed', false);
      expect(basename(fixed)).toHaveLength(basename(ordinary).length);
      expect(basename(restartable)).toHaveLength(basename(ordinary).length);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  test('two boots of the Codex host name their folder the same, and an ordinary run does not', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'capture-host-clock-'));
    try {
      const first = await createCodexHostHome(parent, 'fixed', true);
      await writeFile(join(first, 'left-behind'), 'a previous boot');
      const second = await createCodexHostHome(parent, 'fixed', true);
      expect(second).toBe(first);
      expect(await readdir(second)).toEqual([]);
      expect(await createCodexHostHome(parent, 'restartable', true)).not.toBe(first);
      const ordinary = await createCodexHostHome(parent, 'fixed', false);
      expect(ordinary).not.toBe(first);
      expect(await createCodexHostHome(parent, 'fixed', false)).not.toBe(ordinary);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });
});
