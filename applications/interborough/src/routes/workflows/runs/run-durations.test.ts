/**
 * The times of a run's page: one form everywhere, the one its step list is drawn in, and never
 * parted at the end of a line.
 */
import { describe, expect, test } from 'bun:test';

import { formatDuration } from '~/src/lib/format/index.ts';
import { elapsedWords, tookWords, waitingWords } from './run-durations.ts';

describe('the times of a run’s page', () => {
  test('read as the step list writes them, with their units kept together', () => {
    for (const milliseconds of [420, 3_400, 30_000, 930_000, 3_840_000]) {
      expect(tookWords(milliseconds).replaceAll('\u00a0', ' ')).toBe(formatDuration(milliseconds));
    }
    expect(tookWords(930_000)).toBe('15m\u00a030s');
    expect(tookWords(-5)).toBe('0ms');
  });

  test('count whole seconds while something is going on, or into the run', () => {
    expect(elapsedWords(-20)).toBe('0s');
    expect(elapsedWords(0)).toBe('0s');
    expect(elapsedWords(999)).toBe('0s');
    expect(elapsedWords(1_000)).toBe('1s');
    expect(elapsedWords(72_000)).toBe('1m\u00a012s');
  });

  test('say a wait in its largest unit only', () => {
    expect(waitingWords(0)).toBe('1s');
    expect(waitingWords(40_000)).toBe('40s');
    expect(waitingWords(260_000)).toBe('4m');
    expect(waitingWords(5_400_000)).toBe('1h');
    expect(waitingWords(180_000_000)).toBe('2d');
  });
});
