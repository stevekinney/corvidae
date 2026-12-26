/** The words the run page uses for its steps that depend on a count. */
import { describe, expect, test } from 'bun:test';

import { RUN_STEPS_COPY } from './copy/runs.ts';

describe('the heading of a run’s steps', () => {
  test('says how many steps a run took, or has taken so far', () => {
    expect(RUN_STEPS_COPY.heading(1, 1, false)).toBe('1 step ran');
    expect(RUN_STEPS_COPY.heading(2, 2, false)).toBe('2 steps ran');
    expect(RUN_STEPS_COPY.heading(1, 1, true)).toBe('1 step so far');
    expect(RUN_STEPS_COPY.heading(11, 11, true)).toBe('11 steps so far');
  });

  test('says how many tries the steps took, once one was tried again', () => {
    expect(RUN_STEPS_COPY.heading(2, 2, false, 12)).toBe('2 steps ran in 12 tries');
    expect(RUN_STEPS_COPY.heading(2, 2, true, 3)).toBe('2 steps so far in 3 tries');
    expect(RUN_STEPS_COPY.heading(1, 2, false, 11)).toBe('1 of 2 steps in 11 tries');
    expect(RUN_STEPS_COPY.heading(2, 2, false, 2)).toBe('2 steps ran');
  });

  test('says how many of the steps a filter shows', () => {
    expect(RUN_STEPS_COPY.heading(1, 3, true)).toBe('1 of 3 steps');
  });
});

test('says how many tries a step took, and how far apart when that is known', () => {
  const apart = (shortest: string, longest: string) => ({ shortest, longest });
  expect(RUN_STEPS_COPY.triesApart(11, apart('1m', '1m'))).toBe('11 tries, 1m apart');
  expect(RUN_STEPS_COPY.triesApart(3, apart('10s', '40s'))).toBe('3 tries, 10s to 40s apart');
  expect(RUN_STEPS_COPY.triesApart(2, undefined)).toBe('2 tries');
});
