import { expect, test } from 'bun:test';

const css = await Bun.file(new URL('./tabs.css', import.meta.url)).text();

test('the keyboard ring draws inside the tab, so the clipping tab strip never cuts it', () => {
  expect(css).toMatch(
    /\.cinder-tab:focus-visible\s*\{[^}]*outline-offset:\s*calc\(var\(--cinder-ring-width\) \* -1\);/,
  );
});

test('the select that replaces the tab bar stays a readable width in a wide container', () => {
  expect(css).toMatch(/\.cinder-tabs__collapse\s*\{[^}]*max-inline-size:\s*24rem;/);
});
