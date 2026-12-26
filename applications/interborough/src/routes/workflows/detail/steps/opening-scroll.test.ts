import { describe, expect, test } from 'bun:test';

import { openingScroll } from './opening-scroll.ts';

/** Twenty rows of 50 pixels, in a list that shows 200 of them at once. */
const rows = Array.from({ length: 20 }, (_, at) => ({ top: at * 50, bottom: at * 50 + 50 }));
const HEIGHT = 200;

/** The rows a list scrolled to `top` shows whole. */
function shown(top: number): number[] {
  return rows.flatMap((row, at) => (row.top >= top && row.bottom <= top + HEIGHT ? [at] : []));
}

/** How far above its first whole row the list starts. */
const lead = (top: number) => (rows[shown(top)[0] ?? 0]?.top ?? 0) - top;

describe('openingScroll', () => {
  test('leaves the list at its top when the open step is already on show', () => {
    expect(openingScroll(rows, HEIGHT, 3, 1)).toEqual({ top: 0, room: 0 });
  });

  test('shows the open step and the failure before it, starting on a whole row', () => {
    const { top, room } = openingScroll(rows, HEIGHT, 10, 8);
    expect(shown(top)).toContain(8);
    expect(shown(top)).toContain(10);
    expect(lead(top)).toBe(10);
    expect(room).toBe(0);
  });

  test('shows the failure when the list is too short for both', () => {
    const { top } = openingScroll(rows, HEIGHT, 15, 4);
    expect(shown(top)[0]).toBe(4);
    expect(lead(top)).toBe(10);
  });

  test('starts on a whole row at the end of the list too, with room for it', () => {
    const { top, room } = openingScroll(rows, HEIGHT, 19, undefined);
    expect(shown(top)).toContain(19);
    expect(lead(top)).toBe(10);
    // The list is 1000 tall, and scrolls far enough only with the room added.
    expect(top + HEIGHT).toBe(1000 + room);
    expect(room).toBeLessThan(50);
  });

  test('never stops short of a whole row when rows are not whole pixels tall', () => {
    const uneven = rows.map((_, at) => ({ top: at * 50.4, bottom: at * 50.4 + 50.4 }));
    const { top } = openingScroll(uneven, HEIGHT, 15, 4);
    expect(Number.isInteger(top)).toBe(true);
    // 10 pixels of the row before are the space around its words.
    expect(top).toBeGreaterThanOrEqual(4 * 50.4 - 10);
  });

  test('brings the heading an open try is under, only when the list has room for it', () => {
    expect(shown(openingScroll(rows, HEIGHT, 10, 10, 8).top)).toEqual(
      expect.arrayContaining([8, 10]),
    );
    const { top } = openingScroll(rows, HEIGHT, 15, 15, 4);
    expect(shown(top)).toContain(15);
    expect(shown(top)).not.toContain(4);
  });

  test('centres a failure that opened itself, and stays put when nothing did', () => {
    expect(shown(openingScroll(rows, HEIGHT, 10, 10).top)).toContain(10);
    expect(openingScroll(rows, HEIGHT, -1, undefined)).toEqual({ top: 0, room: 0 });
  });
});
