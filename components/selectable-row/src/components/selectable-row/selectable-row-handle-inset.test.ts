import { describe, expect, test } from 'bun:test';

const source = await Bun.file(new URL('./selectable-row.css', import.meta.url)).text();
const css = source.replace(/\/\*.*?\*\//gs, '').replace(/\s+/g, ' ');

describe('SelectableRow with trailing actions on a narrow row', () => {
  test('the actions drop to their own line under the words instead of squeezing them', () => {
    expect(css).toContain(
      '.cinder-selectable-row--has-trailing-actions { container: cinder-selectable-row / inline-size; }',
    );
    expect(css).toMatch(
      /@container cinder-selectable-row \(inline-size < 28rem\) \{ \.cinder-selectable-row--has-trailing-actions > \.cinder-selectable-row__trailing-actions \{[^}]*grid-column: 1 \/ -1;[^}]*flex-wrap: wrap;/,
    );
  });
});

describe('SelectableRow beside a ListDetail handle', () => {
  test('keeps its text and trailing actions clear of the handle, by the inset the list names', () => {
    // The row's own padding grows by the inset (`--_cinder-list-detail-handle-inset`, unset outside a
    // ListDetail), so the fill still covers the whole row while the time never sits under the handle.
    expect(css).toContain(
      '.cinder-selectable-row:not(.cinder-selectable-row--has-trailing-actions) > .cinder-selectable-row__primary { padding-inline-end: calc( var(--cinder-selectable-row-padding-inline, var(--cinder-space-4)) + var(--_cinder-list-detail-handle-inset, 0px) );',
    );
    expect(css).toMatch(
      /\.cinder-selectable-row__trailing-actions \{[^}]*padding-inline-end: calc\( var\(--cinder-selectable-row-padding-inline, var\(--cinder-space-4\)\) \+ var\(--_cinder-list-detail-handle-inset, 0px\) \);/,
    );
  });
});
