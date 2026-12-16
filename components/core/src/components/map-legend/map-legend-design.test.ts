import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('./map-legend.css', import.meta.url), 'utf8');

describe('MapLegend swatches', () => {
  test('a pill swatch is 2:1 and a cluster swatch is a circle', () => {
    expect(css).toMatch(
      /\.cinder-map-legend__swatch \{[^}]*inline-size: 1\.75rem;[^}]*block-size: 0\.875rem/,
    );
    expect(css).toMatch(
      /data-state='cluster'\] \{[^}]*inline-size: 1\.25rem;[^}]*block-size: 1\.25rem/,
    );
  });

  test('swatches read the marker corpus tokens so the key cannot drift from the markers', () => {
    expect(css).toMatch(/\.cinder-map-legend__swatch \{[^}]*var\(--cinder-map-marker-fill\)/);
    expect(css).toMatch(/data-state='live'\] \{[^}]*var\(--cinder-map-marker-live-fill\)/);
  });
});
