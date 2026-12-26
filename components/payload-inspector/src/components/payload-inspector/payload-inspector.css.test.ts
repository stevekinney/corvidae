/**
 * Round two of the design audit. Round one let a long key wrap inside a 10rem column with no line
 * cap, so one 2,000-character key became a column 1,700px tall; the card shrank to 175px in a flex
 * parent; a nested table's edge fade was drawn in a surface the card does not use; and a comma
 * could begin a wrapped line. Asserted against the stylesheet and the markup, since layout is not
 * computed.
 */
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

import { declarationsFor } from '@lostgradient/component-tooling/test/css-declarations.test-support.ts';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: PayloadInspector } = await import('./payload-inspector.svelte');

afterEach(() => cleanup());

const stylesheet = new URL('./payload-inspector.css', import.meta.url);

describe('PayloadInspector stylesheet', () => {
  test('a long key is clamped to three lines with an ellipsis', () => {
    const key = declarationsFor(stylesheet, '.cinder-payload-inspector__long-key');
    expect(key.get('-webkit-line-clamp')).toBe('3');
    expect(key.get('line-clamp')).toBe('3');
    expect(key.get('overflow')).toBe('hidden');
  });

  test('the line that says how many fields are left out keeps clear of the last row’s rule', () => {
    expect(declarationsFor(stylesheet, '.cinder-payload-inspector__more').get('margin')).toBe(
      'var(--cinder-space-2) 0 0',
    );
  });

  test('the card fills its container instead of shrinking to its content', () => {
    expect(declarationsFor(stylesheet, '.cinder-payload-inspector').get('inline-size')).toBe(
      '100%',
    );
  });

  test('a nested table has a readable maximum width and a fade in the card’s own surface', () => {
    expect(
      declarationsFor(stylesheet, '.cinder-payload-inspector__table').get('max-inline-size'),
    ).toBe('40rem');
    expect(
      declarationsFor(stylesheet, '.cinder-payload-inspector__table .cinder-table-scroll').get(
        '--_cinder-scroll-fade-color',
      ),
    ).toBe('var(--cinder-surface)');
    expect(
      declarationsFor(
        stylesheet,
        '.cinder-payload-inspector__table .cinder-payload-inspector__table-element',
      ).get('min-inline-size'),
    ).toBe('16rem');
  });
});

describe('PayloadInspector inline pairs', () => {
  test('each comma is the last character inside the pair before it, never a span of its own between pairs', () => {
    const { container } = render(PayloadInspector, {
      value: { url: 'https://example.com/a/very/long/path', width: 640, height: 480 },
      label: 'Result',
    });
    const pairs = [...container.querySelectorAll('.cinder-payload-inspector__inline-pair')];
    expect(pairs).toHaveLength(3);
    // Two commas, on the first two pairs; the last pair ends the sentence.
    expect(pairs.map((pair) => pair.textContent?.trimEnd().endsWith(','))).toEqual([
      true,
      true,
      false,
    ]);
    // A word joiner leads each comma, so no line break is allowed between the pair's value (which
    // may end in an atomic inline) and its comma.
    expect(
      pairs.slice(0, 2).map((pair) => pair.querySelector('[aria-hidden="true"]')?.textContent),
    ).toEqual(['\u2060,', '\u2060,']);
    // Nothing sits between the pairs but the one space the sentence may wrap at.
    const inline = container.querySelector('.cinder-payload-inspector__inline');
    expect(
      [...(inline?.children ?? [])].every((child) =>
        child.matches('.cinder-payload-inspector__inline-pair'),
      ),
    ).toBe(true);
  });
});

describe('PayloadInspector long key', () => {
  test('carries its length in a native title, never a floating panel over the card header', async () => {
    const source = await Bun.file(new URL('./_payload-fields.svelte', import.meta.url)).text();
    expect(source).toContain('title={describeLongKey(key)}');
    expect(source).not.toContain('<Tooltip');
  });

  test('a pair and its comma wrap as one unit, so a comma never starts a line', () => {
    const pair = declarationsFor(
      new URL('./payload-inspector.css', import.meta.url),
      '.cinder-payload-inspector__inline-pair',
    );
    expect(pair.get('display')).toBe('inline-block');
    expect(pair.get('max-inline-size')).toBe('100%');
  });
});

describe('PayloadInspector JSON view', () => {
  test('the tree inside the card draws no second filled well', () => {
    const tree = declarationsFor(
      new URL('./payload-inspector.css', import.meta.url),
      '.cinder-payload-inspector__panel > .cinder-json-viewer',
    );
    expect(tree.get('background')).toBe('transparent');
    expect(tree.get('padding')).toBe('0');
  });
});
