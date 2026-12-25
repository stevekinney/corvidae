import { describe, expect, it } from 'bun:test';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { remarkNestingLimit } from './nesting-limit.js';
import { workToParse } from './nesting-limit.test-support.js';

/**
 * What the limit counts is what is open, so any number of closed things side by
 * side reads as it does without the limit.
 */

const limited = unified().use(remarkParse).use(remarkGfm).use(remarkNestingLimit).freeze();
const unlimited = unified().use(remarkParse).use(remarkGfm).freeze();

/** Whether the two parsers build the same tree, without printing either. */
function readsAsWithout(source: string): boolean {
  return Bun.deepEquals(limited.parse(source), unlimited.parse(source));
}

const INLINE: Record<string, (index: number) => string> = {
  brackets: () => '[x]',
  'image brackets': () => '![x]',
  links: () => '[x](u)',
  images: () => '![x](u)',
  'footnote calls': () => '[^1]',
  citations: (index) => `[${index + 1}]`,
  'a mix': (index) => ['[x]', '![x]', '[x](u)', '[^1]', '![x](u)', '[x][y]'][index % 6]!,
  emphasis: () => '*x*',
  'strong emphasis': () => '__x__',
  strikethrough: () => '~x~',
  'double strikethrough': () => '~~x~~',
  'marks and brackets': (index) => ['*x*', '[x]', '~x~', '**[x](u)**'][index % 4]!,
};

// After the siblings: one of everything that the limit can turn into text.
const AFTER = '[b](u) ![c](v) **d** *e* ~f~ g@h.com www.i.com [^1]';

const PLACES: Record<string, (siblings: string[]) => string> = {
  'in a row': (siblings) => `${siblings.join(' ')} ${AFTER}`,
  'on lines of one paragraph': (siblings) => `${siblings.join('\n')}\n${AFTER}`,
  'inside an open bracket': (siblings) => `[open ${siblings.join(' ')} ${AFTER}](w)`,
  'inside open emphasis': (siblings) => `*open ${siblings.join(' ')} ${AFTER}*`,
  'after a stray bracket': (siblings) => `[ ${siblings.join(' ')} ${AFTER}`,
};

const BLOCKS: Record<string, string> = {
  quotes: '> a\n\n',
  'list items': '- a\n',
  lists: '- a\n\n<!-- -->\n\n',
  'nested lists': '- a\n  - b\n',
  'footnote definitions': '[^n]: a\n\n',
  'quoted lists': '> - a\n\n',
};

const COUNTS = [32, 33, 1000];

describe('closed siblings and the nesting limit', () => {
  for (const [name, sibling] of Object.entries(INLINE)) {
    it(`does not count ${name}`, () => {
      for (const [place, arrange] of Object.entries(PLACES)) {
        for (const count of COUNTS) {
          const siblings = Array.from({ length: count }, (_, index) => sibling(index));
          const source = `${arrange(siblings)}\n\n[^1]: note\n\n[y]: /y`;

          expect({ place, count, same: readsAsWithout(source) }).toEqual({
            place,
            count,
            same: true,
          });
        }
      }
    });
  }

  for (const [name, block] of Object.entries(BLOCKS)) {
    it(`does not count ${name}`, () => {
      for (const count of COUNTS) {
        const source = `${block.repeat(count)}\n> - **[b](u)**`;

        expect({ count, same: readsAsWithout(source) }).toEqual({ count, same: true });
      }
    });
  }

  it('reads generated documents with many closed siblings as before', () => {
    let seed = 1;
    const pick = <T>(choices: readonly T[]): T => {
      seed = (seed * 48_271) % 2_147_483_647;
      return choices[seed % choices.length]!;
    };
    const siblings = Object.values(INLINE);
    const wraps = ['%', '[%](u)', '*%*', '**a %**', '> %', '- %', '~~%~~', '![%](v)', '[ %'];
    for (let document = 0; document < 100; document += 1) {
      const count = pick([30, 31, 32, 33, 34, 40, 64, 100, 200]);
      const joiner = pick([' ', '\n', '', ' a ', ', ']);
      let body = Array.from({ length: count }, (_, index) => pick(siblings)(index)).join(joiner);
      for (let depth = pick([0, 1, 2, 3]); depth > 0; depth -= 1) {
        body = pick(wraps).replace('%', () => body);
      }
      const source = `${body} ${AFTER}\n\n[^1]: note\n\n[y]: /y`;

      expect({ document, same: readsAsWithout(source) }).toEqual({ document, same: true });
    }
  });

  it('does no more work for flat siblings than without the limit', () => {
    for (const [name, sibling] of Object.entries(INLINE)) {
      const source = Array.from({ length: 500 }, (_, index) => sibling(index)).join(' ');

      expect({
        name,
        bounded: workToParse(source, true) <= workToParse(source, false) * 1.1,
      }).toEqual({ name, bounded: true });
    }
  });
});
