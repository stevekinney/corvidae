/**
 * Regression test for the Markdown table row splitter used to read the generated Props table.
 * `renderPropsTable` escapes every literal `|` inside a cell as `\|` (both in descriptions and in
 * union-typed Type columns, e.g. `` `"a"` \| `"b"` ``), so splitting on every `|` character,
 * escaped or not, misaligns the columns for any row whose Type or description contains one.
 * `splitTableRow` below follows GFM's own rule for this rather than treating every `\|` as
 * escaped: a `|` is a real delimiter unless it's preceded by an odd run of backslashes. An authored
 * `foo\|bar` becomes `foo\\|bar` once `renderPropsTable`'s own `\|` escaping runs on it, and GFM
 * (and this parser) reads that *even* pair of backslashes as NOT escaping the pipe.
 */

import { describe, expect, test } from 'bun:test';

/** Splits a Markdown table row on unescaped `|`, using GFM's backslash-parity rule. */
function splitTableRow(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let backslashRun = 0;
  for (const char of line) {
    if (char === '\\') {
      backslashRun++;
      current += char;
      continue;
    }
    if (char === '|' && backslashRun % 2 === 0) {
      cells.push(current.trim());
      current = '';
      backslashRun = 0;
      continue;
    }
    current += char;
    backslashRun = 0;
  }
  cells.push(current.trim());
  return cells;
}

describe('splitTableRow — backslash-parity delimiter handling', () => {
  test('an odd backslash run keeps the pipe inside its cell (escaped)', () => {
    expect(splitTableRow('|a|b\\|c|d|')).toEqual(['', 'a', 'b\\|c', 'd', '']);
  });

  test('an even backslash run treats the pipe as a real delimiter', () => {
    expect(splitTableRow('|a|b\\\\|c|d|')).toEqual(['', 'a', 'b\\\\', 'c', 'd', '']);
  });

  test('a single unescaped pipe is always a delimiter', () => {
    expect(splitTableRow('|a|b|c|')).toEqual(['', 'a', 'b', 'c', '']);
  });

  test('three backslashes (odd) before a pipe still escapes it', () => {
    expect(splitTableRow('|a|b\\\\\\|c|d|')).toEqual(['', 'a', 'b\\\\\\|c', 'd', '']);
  });
});
