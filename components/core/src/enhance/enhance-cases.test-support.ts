/** The blocks the server-render test and the browser spec both copy from. */
import type { FixtureBlock } from './enhance.fixture.svelte';

/** Sources whose rebuilding from markup is easy to get wrong. */
export const sources: Record<string, string> = {
  one: 'const first = 1;',
  empty: '',
  'only a newline': '\n',
  'final newline': 'a\n',
  'two final newlines': 'a\n\n',
  'empty lines': '\n\nfirst\n\n\nlast',
  tabs: '\tif (a) {\n\t\tb();\n\t}',
  'trailing spaces': 'one   \n  two  ',
  CRLF: 'one\r\ntwo\r\n\r\nthree',
  'CRLF with a final newline': 'one\r\ntwo\r\n',
  'lone CR': 'one\rtwo',
  'mixed endings': 'one\r\ntwo\nthree',
  markup: 'const x = "<b>" && `&amp;` > 1;',
  'long line with flags': `run --notify --dry-run https://example.com/${'path/'.repeat(30)}\n  next`,
  unicode: 'const smile = "\u{1F600} \u00a0 caf\u00e9";',
};

/** Each way a block draws its code. All but the last two draw text the source can be read from. */
export const variants: Record<string, Omit<FixtureBlock, 'code'>> = {
  plain: {},
  'numbered with a filename and a note': {
    lineNumbers: true,
    filename: 'src/totals.ts',
    annotate: true,
  },
  'wrapped, numbered and highlighted lines': {
    wrap: true,
    lineNumbers: true,
    highlightLine: true,
    annotate: true,
  },
  highlighter: { drawn: 'highlighter' },
  'highlighter, numbered': { drawn: 'highlighter', lineNumbers: true, annotate: true, wrap: true },
  highlightedHtml: { drawn: 'highlightedHtml' },
  'highlightedHtml with no line elements': { drawn: 'no-lines' },
  'a highlighter that rewrites the text': { drawn: 'rewritten' },
};

/**
 * Text only a real parser reads right: happy-dom repeats part of a text node that holds an escaped
 * comment opener, so only the browser spec copies these.
 */
export const parserSources: Record<string, string> = {
  comment: '<!-- not a comment -->\nif (a > b) c();',
};

export const casesOf = (from: Record<string, string>) =>
  Object.entries(variants).flatMap(([variant, props]) =>
    Object.entries(from).map(([source, code]) => ({
      name: `${source}, ${variant}`,
      block: { ...props, code },
    })),
  );

export const cases = casesOf(sources);
