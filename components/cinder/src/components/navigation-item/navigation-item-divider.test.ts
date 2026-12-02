import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('./navigation-item.css', import.meta.url), 'utf8');

describe('NavigationItem row divider', () => {
  // happy-dom computes no pseudo-element, so the cancelling rule is read from the stylesheet.
  test('is cancelled for tabs set side by side', () => {
    expect(css).toMatch(
      /\[data-variant='horizontal'\]\[data-cinder-row-divider\]::after,\s*\.cinder-navigation-bar\[data-cinder-placement='bottom'\]\s+\.cinder-navigation-item\[data-cinder-row-divider\]::after\s*\{\s*content:\s*none;/,
    );
  });
});
