import { describe, expect, test } from 'bun:test';

const css = await Bun.file(new URL('./table-of-contents.css', import.meta.url)).text();

describe('TableOfContents indentation', () => {
  test('a nested list is indented by its links, so an active link fills the whole row', () => {
    const nestedList = css.match(/\.cinder-table-of-contents__list--nested\s*\{([^}]*)\}/)?.[1];
    expect(nestedList).not.toContain('margin-inline-start');
    expect(css).toMatch(
      /\.cinder-table-of-contents__list--nested \.cinder-table-of-contents__link\s*\{[^}]*padding-inline-start:\s*calc\(0\.75rem \+ var\(--cinder-table-of-contents-link-indent-step\)\)/,
    );
  });
});

describe('TableOfContents current section', () => {
  test('the current link carries a fill and an accent bar that hover does not', () => {
    expect(css).toMatch(
      /\.cinder-table-of-contents__link--active\s*\{[^}]*background:\s*var\(--cinder-selected-background\);/,
    );
    expect(css).toMatch(
      /\.cinder-table-of-contents__link--active::before\s*\{[^}]*inline-size:\s*2px;[^}]*background:\s*var\(--cinder-accent-solid\);/,
    );
    expect(css).toMatch(
      /\.cinder-table-of-contents__link:hover\s*\{[^}]*background:\s*var\(--cinder-surface-hover\);/,
    );
  });
});
