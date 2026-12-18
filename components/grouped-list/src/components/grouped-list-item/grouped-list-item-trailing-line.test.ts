import { expect, test } from 'bun:test';

const source = await Bun.file(new URL('./grouped-list-item.css', import.meta.url)).text();
const css = source.replace(/\/\*.*?\*\//gs, '').replace(/\s+/g, ' ');

// Layout cannot run here, so the rule is pinned against the CSS: the trailing value's box is a
// minimum one title line tall and its line height follows its own text, so enlarged text grows the
// box instead of overflowing a fixed one.
test('the trailing value holds its text at an enlarged size', () => {
  const rule =
    css.match(/\.cinder-grouped-list-item__trailing \{ position: relative;[^}]*\}/)?.[0] ?? '';
  expect(rule).toContain('min-block-size: var(--_cinder-grouped-list-item-title-line);');
  expect(rule).toContain(
    '--_cinder-grouped-list-item-trailing-line: max( var(--_cinder-grouped-list-item-title-line), 1.25em );',
  );
  expect(rule).toContain('line-height: var(--_cinder-grouped-list-item-trailing-line);');
  expect(rule).not.toMatch(/(?<![-\w])block-size:/);
});
