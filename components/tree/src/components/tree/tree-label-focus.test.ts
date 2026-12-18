import { describe, expect, test } from 'bun:test';

// A cut tree label showed its full text only through a title attribute, which never shows on touch,
// so two sibling rows that differ only at the end could not be told apart. Every label now wraps;
// only a virtualized tree, whose rows are one fixed height, keeps the ellipsis. The unlayered
// truncate utility would outrank the layer, so the tree item no longer carries it.

const css = await Bun.file(new URL('./tree.css', import.meta.url)).text();
const itemMarkup = await Bun.file(new URL('../tree-item/tree-item.svelte', import.meta.url)).text();

describe('tree labels', () => {
  test('wrap at rest, so a long label is readable without focus or hover', () => {
    expect(css).toMatch(
      /\n {2}\.cinder-tree-item__label \{[^}]*white-space: normal;[^}]*overflow-wrap: anywhere;/s,
    );
    expect(css).not.toMatch(/\n {2}\.cinder-tree-item__label \{[^}]*text-overflow: ellipsis/s);
  });

  test('end in an ellipsis only in a virtualized tree, whose rows are one fixed height', () => {
    expect(css).toMatch(
      /\.cinder-tree\[data-cinder-virtualized\] \.cinder-tree-item__label \{[^}]*overflow: hidden;[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/s,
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
