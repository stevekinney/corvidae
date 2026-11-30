import { describe, expect, test } from 'bun:test';

const source = await Bun.file(new URL('./grouped-list-item.css', import.meta.url)).text();
const css = source.replace(/\/\*.*?\*\//gs, '').replace(/\s+/g, ' ');

describe('GroupedListItem beside a ListDetail handle', () => {
  test('ends clear of the handle, chevron included, by the inset the list names', () => {
    // The row ends the inset early, and the chevron's box (which covers the whole row, past its end
    // padding) keeps the inset itself, so the chevron is never under the handle.
    expect(css).toMatch(
      /\.cinder-grouped-list-item \{[^}]*padding-inline-end: var\(--_cinder-list-detail-handle-inset, 0px\);/,
    );
    expect(css).toMatch(
      /\.cinder-grouped-list-item__chevron \{[^}]*padding-inline-end: calc\(var\(--cinder-space-2\) \+ var\(--_cinder-list-detail-handle-inset, 0px\)\);/,
    );
  });
});
