/**
 * The neutral banner's fill sits one step stronger than the shared status-surface recipe (Loupe
 * audit decisions, 2026-12-15). happy-dom resolves no `light-dark()`, so the rules are pinned
 * against the CSS source. Forced colours keep the recipe's Canvas pair.
 */
import { expect, test } from 'bun:test';

const css = await Bun.file(new URL('./banner.css', import.meta.url)).text();

test('the neutral banner paints its own stronger ground in background and border', () => {
  expect(css).toContain('@media not (forced-colors: active)');
  expect(css).toMatch(
    /\.cinder-banner\[data-cinder-variant='neutral'\]\.cinder-_status-surface \{\s*background-color: var\(--_cinder-banner-neutral-ground\);/,
  );
  expect(css).toMatch(
    /\.cinder-banner\[data-cinder-variant='neutral'\]\.cinder-_status-surface-border \{\s*border-color: var\(--_cinder-banner-neutral-ground\);/,
  );
  expect(css).toContain('oklch(from var(--_cinder-status-base) 92% 0.034 h)');
  expect(css).toContain('oklch(from var(--_cinder-status-base) 24% 0.04 h)');
});
