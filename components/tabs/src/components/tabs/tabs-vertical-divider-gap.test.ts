import { expect, test } from 'bun:test';

const css = await Bun.file(new URL('./tabs.css', import.meta.url)).text();

test('a vertical tab list keeps its tabs a gap away from the divider, and the active stripe crosses it', () => {
  expect(css).toMatch(
    /\.cinder-tab-list\[data-cinder-orientation='vertical'\]\s*\{[^}]*padding-inline-end:\s*var\(--_cinder-tab-list-divider-gap\);[^}]*--_cinder-tab-list-divider-gap:\s*var\(--cinder-space-1\);/,
  );
  expect(css).toMatch(/right:\s*calc\(-1px - var\(--_cinder-tab-list-divider-gap, 0px\)\);/);
});
