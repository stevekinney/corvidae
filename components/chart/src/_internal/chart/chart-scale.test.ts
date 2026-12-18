import { describe, expect, test } from 'bun:test';
import { createNiceTicks } from './chart-scale.ts';

describe('createNiceTicks', () => {
  test('rounds a data maximum of 41 up to a round tick', () => {
    const { domain, ticks } = createNiceTicks([0, 41], 5);
    expect(domain).toEqual([0, 50]);
    expect(ticks).toEqual([0, 10, 20, 30, 40, 50]);
  });

  test('reads 0, 50, 100, 150, 200, 250 for a maximum of 210', () => {
    const { ticks } = createNiceTicks([0, 210], 5);
    expect(ticks).toEqual([0, 50, 100, 150, 200, 250]);
  });

  test('keeps fractional steps free of floating point noise', () => {
    const { domain, ticks } = createNiceTicks([0, 0.95], 5);
    expect(domain).toEqual([0, 1]);
    expect(ticks).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
  });

  test('extends a negative minimum down to a round tick', () => {
    const { domain, ticks } = createNiceTicks([-13, 77], 5);
    expect(domain).toEqual([-20, 80]);
    expect(ticks).toEqual([-20, 0, 20, 40, 60, 80]);
  });

  test('falls back to even ticks for a collapsed domain', () => {
    expect(createNiceTicks([3, 3], 3).ticks).toEqual([3, 3, 3]);
  });
});
