import { describe, expect, test } from 'bun:test';
import { iconsBeside, ticksThatFit } from './gantt-layout.ts';

/** Labels `width` wide on a track 300 wide, the first and last aligned to its edges. */
const labels = (count: number, width: number) =>
  Array.from({ length: count }, (_, index) => {
    const at = (300 * index) / (count - 1);
    const left = index === 0 ? at : index === count - 1 ? at - width : at - width / 2;
    return { left, right: left + width };
  });

describe('ticksThatFit', () => {
  test.each([
    ['four that fit', labels(4, 50), [0, 1, 2, 3]],
    ['four that do not', labels(4, 80), [0, 3]],
    ['five that collide', labels(5, 70), [0, 2, 4]],
    ['only the ends', labels(3, 140), [0, 2]],
  ])('keeps %s', (_, spans, expected) => {
    expect([...ticksThatFit(spans)].toSorted((first, second) => first - second)).toEqual(expected);
  });

  test('works from right to left', () => {
    const mirrored = labels(4, 50).map(({ left, right }) => ({ left: -right, right: -left }));
    expect([...ticksThatFit(mirrored)]).toHaveLength(4);
  });
});

describe('iconsBeside', () => {
  const bar = (targetId: string, start: number, size: number, lane = 0) => ({
    targetId,
    start,
    size,
    lane,
  });
  const beside = (...bars: ReturnType<typeof bar>[]) =>
    Object.fromEntries(iconsBeside([{ bars }], 200));

  test('puts the icon after a narrow bar with room there', () => {
    expect(beside(bar('a', 10, 2))).toEqual({ a: 'after' });
  });
  test('puts it before one at the end of the track', () => {
    expect(beside(bar('a', 98, 2))).toEqual({ a: 'before' });
  });
  test('leaves a wide bar and a crowded one alone', () => {
    expect(beside(bar('a', 0, 45), bar('b', 46, 2), bar('c', 49, 51))).toEqual({});
  });
  test('does not give two bars the same room', () => {
    // 24 pixels between them holds one icon.
    expect(beside(bar('a', 0, 2), bar('b', 14, 2), bar('c', 16, 84))).toEqual({ a: 'after' });
  });
  test('looks only along the bar’s own lane', () => {
    expect(beside(bar('a', 10, 2), bar('b', 0, 100, 1))).toEqual({ a: 'after' });
  });
});
