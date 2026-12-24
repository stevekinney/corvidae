import { describe, expect, test } from 'bun:test';

import { minimalChange, normalizeLineBreaks } from './code-editor-change.ts';

function apply(previous: string, next: string): string {
  const change = minimalChange(previous, next);
  if (!change) return previous;
  return previous.slice(0, change.from) + change.insert + previous.slice(change.to);
}

describe('minimalChange', () => {
  test('is nothing for equal text', () => {
    expect(minimalChange('abc', 'abc')).toBeUndefined();
  });

  test.each([
    ['one two three', 'one two four', { from: 8, to: 13, insert: 'four' }],
    ['abc', 'abXc', { from: 2, to: 2, insert: 'X' }],
    ['aaa', 'aa', { from: 2, to: 3, insert: '' }],
    ['aa', 'aaa', { from: 2, to: 2, insert: 'a' }],
    ['', 'new', { from: 0, to: 0, insert: 'new' }],
  ])('turns %j into %j with one replacement', (previous, next, expected) => {
    expect(minimalChange(previous, next)).toEqual(expected);
  });

  test('never splits a surrogate pair', () => {
    // U+1F600 and U+1F601 share their high surrogate, and U+1F200 and U+1F600 their low one.
    for (const [previous, next] of [
      ['a\u{1F600}b', 'a\u{1F601}b'],
      ['a\u{1F600}b', 'a\u{1F200}b'],
    ] as const) {
      expect(minimalChange(previous, next)).toEqual({ from: 1, to: 3, insert: next.slice(1, 3) });
      expect(apply(previous, next)).toBe(next);
    }
  });

  test('reads every line break as one newline', () => {
    expect(normalizeLineBreaks('a\r\nb\rc\n')).toBe('a\nb\nc\n');
  });
});
