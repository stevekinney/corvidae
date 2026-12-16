/**
 * `--cinder-data-list-inline-inset` is how far a status-first row, a group header, the row
 * hairline and the insertion strip keep their content from the list's inline edges. A page that
 * runs its list edge to edge sets it to its gutter, so every one of them must read it, with the
 * old half step as the fallback. happy-dom computes no styles from stylesheets, so the rules are
 * pinned against the CSS source.
 */
import { describe, expect, test } from 'bun:test';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';

const css = await Bun.file(new URL('./data-list.css', import.meta.url)).text();
const rowCss = await Bun.file(
  new URL('../stacked-list-item/stacked-list-item.css', import.meta.url),
).text();

const INSET = 'var(--cinder-data-list-inline-inset, var(--cinder-space-3-5))';
const ROW = ':where(.cinder-data-list, .cinder-data-list-group__items)';

describe('DataList inline inset', () => {
  test('a status-first row pads its inline edges by the inset', () => {
    const row = declarationsFor(
      rowCss,
      ".cinder-stacked-list-item.cinder-stacked-list-item--lines:not([data-cinder-density='condensed'])",
    );
    expect(row.get('padding-inline')).toBe(INSET);
  });

  test('a group header pads by the inset, and its trailing label keeps it too', () => {
    const header = declarationsFor(css, '.cinder-data-list-group__header');
    expect(header.get('padding')).toContain(INSET);
    expect(header.get('padding-inline-end')?.replaceAll(/\s+/g, ' ')).toContain(INSET);
  });

  test('the row hairline is inset by the inset', () => {
    const hairline = declarationsFor(
      css,
      `${ROW} > .cinder-stacked-list-item--lines:not([data-cinder-density='condensed'])::after`,
    );
    expect(hairline.get('inset-inline')).toBe(INSET);
  });

  test('the group header rule is inset like the row hairlines, never full width', () => {
    const header = declarationsFor(
      css,
      '.cinder-data-list-group__header.cinder-group-label--ruled',
    );
    expect(header.get('border-block-end')).toBe('0');
    const rule = declarationsFor(
      css,
      '.cinder-data-list-group__header.cinder-group-label--ruled::after',
    );
    expect(rule.get('inset-inline')).toBe(INSET);
  });

  test('the insertion strip pads by the inset', () => {
    const strip = declarationsFor(css, '.cinder-data-list-live[data-announced]');
    expect(strip.get('padding')).toContain(INSET);
  });
});

describe('DataList plain rows', () => {
  test('a plain row and its hairline sit on the same inset as a status-first row', () => {
    const hairline = declarationsFor(
      css,
      `${ROW} > .cinder-stacked-list-item:not(.cinder-stacked-list-item--band)::after`,
    );
    expect(hairline.get('inset-inline')).toBe(INSET);
    const plain = declarationsFor(
      css,
      `${ROW} > .cinder-stacked-list-item:not( .cinder-stacked-list-item--lines, .cinder-stacked-list-item--band, .cinder-stacked-list-item--group, [data-cinder-density='condensed'] )`,
    );
    expect(plain.get('padding-inline')).toBe(INSET);
  });
});
