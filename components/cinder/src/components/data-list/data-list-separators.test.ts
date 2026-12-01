/**
 * A DataList draws a quiet hairline between its rows, inset to their text, and none after the last
 * row of a list or a group (the owner's delegated decision of 2026-11-25: the one exception to "no
 * rules inside groups"). happy-dom computes no styles from stylesheets, so the rules are pinned
 * against the CSS source; `scripts/browser-fixtures/tests/data-list-separators.playwright.ts`
 * measures them in a browser.
 */

import { describe, expect, test } from 'bun:test';

import { parse, type Rule } from 'postcss';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';

const css = await Bun.file(new URL('./data-list.css', import.meta.url)).text();
const rowCss = await Bun.file(
  new URL('../stacked-list-item/stacked-list-item.css', import.meta.url),
).text();

const ROW = ':where(.cinder-data-list, .cinder-data-list-group__items)';

describe('DataList row separators', () => {
  test('a row of a list or a group draws a muted hairline, inset to its text', () => {
    const separator = declarationsFor(
      css,
      `${ROW} > .cinder-stacked-list-item:not(.cinder-stacked-list-item--band)::after`,
    );
    expect(separator.get('block-size')).toBe('var(--cinder-border-width)');
    expect(separator.get('background')).toBe('var(--cinder-border-muted)');
    expect(separator.get('inset-block-end')).toBe('0');
    expect(separator.get('inset-inline')).toBe('var(--cinder-space-4)');
    expect(separator.get('pointer-events')).toBe('none');
  });

  test('the last row of an ungrouped list and of a group draws none', () => {
    expect(
      declarationsFor(css, `${ROW} > .cinder-stacked-list-item:last-child::after`).get('content'),
    ).toBe('none');
    expect(
      declarationsFor(css, '.cinder-data-list-group__items > :last-child').get('border-block-end'),
    ).toBe('0');
  });

  test('a row followed by a tinted group header, a band row or a group row draws none', () => {
    const followed = parse(css)
      .nodes.flatMap((node) => (node.type === 'atrule' ? (node.nodes ?? []) : [node]))
      .filter(
        (node): node is Rule =>
          node.type === 'rule' &&
          node.selector
            .replace(/\s+/g, ' ')
            .replace(/\( /g, '(')
            .replace(/ \)/g, ')')
            .includes(
              ':has(+ :is(.cinder-data-list-group, .cinder-stacked-list-item--band, .cinder-stacked-list-item--group))::after',
            ),
      );
    expect(followed).toHaveLength(1);
    const content = followed[0]?.nodes.find(
      (declaration) => declaration.type === 'decl' && declaration.prop === 'content',
    );
    expect(content?.type === 'decl' ? content.value : undefined).toBe('none');
  });

  test('StackedListItem draws no separator of its own, so a Timeline item or a Skeleton row has none', () => {
    expect(rowCss).not.toContain('border-block-end');
    expect(rowCss).not.toContain('border-bottom');
  });

  test('the header comment no longer claims the row owns a border', () => {
    expect(css).not.toContain('owns its own `border-bottom`');
  });
});

describe('StackedListItem status in a wide row', () => {
  test('the status wraps inside its column with a gap before the title, and is never cut', () => {
    const status = declarationsFor(
      rowCss,
      '.cinder-stacked-list-item--lines .cinder-stacked-list-item__status',
    );
    expect(status.get('white-space')).toBe('normal');
    expect(status.get('min-inline-size')).toBe('0');
    expect(status.get('padding-inline-end')).toBe('var(--cinder-space-3)');
  });

  test('the status column keeps the documented 8rem (128px) width', () => {
    const column = declarationsFor(
      rowCss,
      '.cinder-stacked-list-item--lines.cinder-stacked-list-item--status-column > .cinder-stacked-list-item__layout',
    );
    const track = (column.get('--_cinder-status-track') ?? '').replace(/\s+/g, ' ');
    // The list may set the track (`statusTrack`); unset, the word's width falls back to 8rem, and
    // the gap before the title is added to it.
    expect(track).toBe(
      'calc( var(--cinder-stacked-list-item-status-track, var(--_cinder-status-width, 8rem)) + var(--cinder-space-3) )',
    );
    expect(column.has('--_cinder-status-width')).toBe(false);
  });
});
