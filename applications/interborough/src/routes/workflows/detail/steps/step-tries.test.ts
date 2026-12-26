import type { WorkflowTimelineEntry } from '@lostgradient/weft';
import { describe, expect, test } from 'bun:test';

import { earlierTries, groupTries, sharedReason, spanOfTries, waitsBetween } from './step-tries.ts';

function entry(
  step: number,
  overrides: Partial<WorkflowTimelineEntry> = {},
): WorkflowTimelineEntry {
  return {
    step,
    operationType: 'activity',
    operationLabel: 'agent',
    inputSummary: '{}',
    timestamp: step * 1_000,
    status: 'failed',
    ...overrides,
  };
}

const keys = (entries: readonly WorkflowTimelineEntry[]) => entries.map((each) => each.step);

describe('groupTries', () => {
  test('puts the tries that follow each other under one step, and leaves a step tried once alone', () => {
    const shown = [1, 2, 3, 4, 5, 6].map((step) => entry(step));
    const numbers = new Map([
      [1, 1],
      [2, 2],
      [3, 2],
      [4, 3],
      [5, 4],
      [6, 4],
    ]);
    const tries = new Map([
      [3, 2],
      [6, 2],
    ]);
    expect(groupTries(shown, numbers, tries).map(keys)).toEqual([
      [2, 3],
      [5, 6],
    ]);
  });

  test('leaves the two operations of one step, neither a try of the other, apart', () => {
    const numbers = new Map([
      [1, 1],
      [2, 1],
    ]);
    expect(groupTries([entry(1), entry(2)], numbers, new Map())).toEqual([]);
  });
});

test('folds all but the latest tries of a step tried many times', () => {
  const tried = (count: number) => Array.from({ length: count }, (_, at) => entry(at + 1));
  expect(earlierTries(tried(4))).toEqual([]);
  expect(keys(earlierTries(tried(5)))).toEqual([1, 2]);
  expect(keys(earlierTries(tried(11)))).toHaveLength(8);
});

test('gives a reason only when every try that failed had the same one', () => {
  const because = (step: number, outputSummary: string) => entry(step, { outputSummary });
  const ended = entry(3, { status: 'completed', outputSummary: '{"ok":true}' });
  expect(sharedReason([because(1, 'No answer'), because(2, 'No answer'), ended])).toBe('No answer');
  expect(sharedReason([because(1, 'No answer'), because(2, 'Refused')])).toBeUndefined();
  expect(sharedReason([because(1, 'No answer'), entry(2)])).toBeUndefined();
  expect(sharedReason([entry(1), entry(2)])).toBeUndefined();
});

test('gives the shortest and longest wait, and none when no length is kept', () => {
  const wait = (duration?: number) =>
    entry(1, { operationType: 'sleep', ...(duration === undefined ? {} : { duration }) });
  expect(waitsBetween([wait(60_000), wait(10_000), wait()])).toEqual({
    shortest: '10s',
    longest: '1m',
  });
  expect(waitsBetween([wait()])).toBeUndefined();
});

test('spans the first start to the last end, or to now while the last is going', () => {
  const first = entry(1, { duration: 500 });
  expect(spanOfTries([first, entry(4, { duration: 2_000 })], undefined)).toBe(5_000);
  expect(spanOfTries([first, entry(4, { status: 'running' })], 700)).toBe(3_700);
  expect(spanOfTries([first, entry(4, { status: 'running' })], undefined)).toBeUndefined();
});
