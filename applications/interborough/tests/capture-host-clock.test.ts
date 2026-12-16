import { describe, expect, test } from 'bun:test';

import { SAMPLE_NOW_MILLISECONDS } from '~/fixtures/sample-now.ts';
import {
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
