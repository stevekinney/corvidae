import { describe, expect, test } from 'bun:test';

import { coverProgress, readLength, sectionScale } from './stacked-sections-scale.ts';

const covered = (index: number, count: number, width = 640, inset = 16) =>
  sectionScale({ index, count, inset, width, progress: 1 });

describe('fully covered scale', () => {
  test('steps each edge in by the inset per section above, so every width steps evenly', () => {
    // 2 × 16 px per level off 640 px is 0.05 a level; off 1280 px it is 0.025.
    expect([0, 1, 2].map((index) => covered(index, 3))).toEqual([0.9, 0.95, 1]);
    expect([0, 1, 2].map((index) => covered(index, 3, 1280))).toEqual([0.95, 0.975, 1]);
  });

  test('shrinks the step on a narrow stack so every level stays distinct and above 80%', () => {
    const scales = [0, 1, 2, 3].map((index) => covered(index, 4, 280));
    expect(new Set(scales).size).toBe(4);
    expect(scales[0]).toBeCloseTo(0.8);
    expect(Math.min(...scales)).toBeGreaterThanOrEqual(0.8 - 1e-9);
  });

  test('leaves a section with no width at full size', () => {
    expect(covered(0, 3, 0)).toBe(1);
  });
});

describe('coverProgress', () => {
  test('runs from 0 a full section away to 1 when the next section is pinned', () => {
    expect(coverProgress(400, 400)).toBe(0);
    expect(coverProgress(100, 400)).toBe(0.75);
    expect(coverProgress(0, 400)).toBe(1);
  });

  test('clamps a next section that is further away or has scrolled past', () => {
    expect(coverProgress(900, 400)).toBe(0);
    expect(coverProgress(-20, 400)).toBe(1);
  });

  test('treats a section with no height as covered only once the next one reaches it', () => {
    expect(coverProgress(0, 0)).toBe(1);
    expect(coverProgress(10, 0)).toBe(0);
  });
});

describe('sectionScale', () => {
  test('moves from full size toward the covered scale as the next section rises', () => {
    const at = (progress: number) =>
      sectionScale({ index: 0, count: 3, inset: 16, width: 640, progress });
    expect(at(0)).toBe(1);
    expect(at(0.5)).toBeCloseTo(0.95);
  });
});

describe('readLength', () => {
  test('reads pixel and rem lengths and falls back on anything else', () => {
    expect(readLength('12px', 16, 99)).toBe(12);
    expect(readLength(' 1.5rem', 16, 99)).toBe(24);
    expect(readLength('calc(1rem + 2px)', 16, 99)).toBe(99);
    expect(readLength('', 16, 99)).toBe(99);
  });
});
