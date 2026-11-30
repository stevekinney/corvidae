import { describe, expect, test } from 'bun:test';

import { highlightMarkdownSource } from './source-highlighting.ts';

function joined(source: string): string {
  return highlightMarkdownSource(source)
    .map((segment) => segment.text)
    .join('');
}

describe('highlightMarkdownSource', () => {
  test('keeps the source exactly while treating headings and inline code distinctly', () => {
    const source = '## Role\nUse `lookup_order` before replying.';
    expect(joined(source)).toBe(source);
    expect(highlightMarkdownSource(source)).toEqual([
      { kind: 'heading-marker', text: '##' },
      { kind: 'text', text: ' ' },
      { kind: 'heading', text: 'Role' },
      { kind: 'text', text: '\nUse ' },
      { kind: 'marker', text: '`' },
      { kind: 'code', text: 'lookup_order' },
      { kind: 'marker', text: '`' },
      { kind: 'text', text: ' before replying.' },
    ]);
  });

  test('leaves an unclosed code marker as editable source text', () => {
    expect(highlightMarkdownSource('Use `lookup_order')).toEqual([
      { kind: 'text', text: 'Use `lookup_order' },
    ]);
  });
});
