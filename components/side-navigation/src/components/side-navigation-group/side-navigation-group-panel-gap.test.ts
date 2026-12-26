import { expect, test } from 'bun:test';

const css = await Bun.file(new URL('./side-navigation-group.css', import.meta.url)).text();

test('a collapsible group leaves one row gap between its trigger and its first row', () => {
  expect(css).toMatch(
    /\.cinder-side-navigation-group__panel\s*\{[^}]*padding-block:\s*var\(--cinder-space-1\) 0;/,
  );
});

test('a static section has no trigger, so its list takes no gap above it', () => {
  expect(css).toMatch(
    /\[data-cinder-static\] > \.cinder-side-navigation-group__panel\s*\{[^}]*padding-block-start:\s*0;/,
  );
});

test('nested rows take the same row gap as the top level', () => {
  expect(css).toMatch(
    /\.cinder-side-navigation-group__panel\s*\{[^}]*gap:\s*var\(--cinder-side-navigation-list-gap, var\(--cinder-space-1\)\);/,
  );
});

test('a group trigger hovers in the neutral ink tint a navigation row does, never the selected fill', () => {
  expect(css).toMatch(
    /__trigger:hover:not\(\[aria-disabled='true'\]\) \{[^}]*background-color:\s*color-mix\(in oklch, var\(--cinder-border-ink\), transparent 96%\);/,
  );
});
