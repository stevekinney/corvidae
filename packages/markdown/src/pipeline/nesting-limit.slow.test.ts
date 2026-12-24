import { describe, expect, it } from 'bun:test';
import { workToParse } from './nesting-limit.test-support.js';

const OPENERS = ['[', '![', '[^', '![^', '*', '_', '~', '`', '$', '<', '>', '- '];
const TAILS = ['', 'a', ' ', '\n', 'a@b.c'];

const UNITS: readonly string[] = [
  ...OPENERS.flatMap((opener) => TAILS.map((tail) => opener + tail)),
  ...OPENERS.flatMap((first) => OPENERS.map((second) => first + second)),
];

/**
 * Inputs whose work already grows with the square of their length without the
 * limit: `micromark` walks the text once for each pair of emphasis or
 * strikethrough marks. Their work is compared with that of the unlimited parse,
 * which shows only that the limit makes it no worse: nothing here bounds it.
 */
const QUADRATIC_WITHOUT_THE_LIMIT: ReadonlySet<string> = new Set([
  ...['*', '_', '~'].flatMap((mark) =>
    ['[', '![', '[^', '![^', '*', '_', '~'].map((other) => mark + other),
  ),
  ...['[', '![', '[^', '![^', '`', '$', '<'].flatMap((opener) =>
    ['*', '_', '~'].map((mark) => opener + mark),
  ),
  ...['`', '$', '<', '>'].flatMap((other) => ['*', '_', '~'].map((mark) => mark + other)),
  ...['*', '_', '~'].map((mark) => `>${mark}`),
  '*a',
  '*a@b.c',
  '~a',
  '~a@b.c',
]);

const SMALL = 5000;
const LARGE = 50_000;
/** Enough to compare two parses of an input whose work grows with the square. */
const COMPARED = 1000;

describe('the work of parsing a repeated opener', () => {
  for (const unit of UNITS) {
    it(`grows with the length of ${JSON.stringify(unit)}`, () => {
      const source = (size: number) => unit.repeat(Math.ceil(size / unit.length));
      if (QUADRATIC_WITHOUT_THE_LIMIT.has(unit)) {
        expect(workToParse(source(COMPARED), true)).toBeLessThanOrEqual(
          workToParse(source(COMPARED), false) * 1.1,
        );
      } else {
        // Ten times the input, and room for what a short one does not reach.
        expect(workToParse(source(LARGE), true)).toBeLessThanOrEqual(
          workToParse(source(SMALL), true) * 12,
        );
      }
    });
  }
});
