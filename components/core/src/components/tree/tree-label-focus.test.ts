import { describe, expect, test } from 'bun:test';

// A cut tree label showed its full text only through a title attribute, which never shows on touch.
// The row that has focus now wraps its whole label. The unlayered truncate utility would outrank
// the layer, so the tree item no longer carries it.

const css = await Bun.file(new URL('./tree.css', import.meta.url)).text();
const itemMarkup = await Bun.file(new URL('../tree-item/tree-item.svelte', import.meta.url)).text();

describe('tree labels', () => {
  test('end in an ellipsis until the row has focus, then wrap', () => {
    expect(css).toMatch(
      /\n {2}\.cinder-tree-item__label \{[^}]*overflow: hidden;[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/s,
    );
    expect(css).toMatch(
      /\.cinder-tree-item:focus-visible > \.cinder-tree-item__row \.cinder-tree-item__label,[^{]*\{[^}]*white-space: normal;[^}]*overflow-wrap: anywhere;/s,
    );
  });

  test('the tree item does not carry the unlayered truncate utility that would defeat that', () => {
    expect(itemMarkup).not.toContain('cinder-_truncate');
  });

  test('a virtualized tree leaves a ring-width gap around its rows', () => {
    expect(css).toMatch(
      /\.cinder-tree\[data-cinder-virtualized\] \{[^}]*padding: var\(--cinder-space-0-5\);/s,
    );
  });
});
