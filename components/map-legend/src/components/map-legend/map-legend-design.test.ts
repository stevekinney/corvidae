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

describe('MapLegend rows and swatches', () => {
  test('entries size to their content with one gap, so a long label never widens one gap', () => {
    const legendCss = readFileSync(new URL('./map-legend.css', import.meta.url), 'utf8');
    const items = legendCss.match(/\.cinder-map-legend__items \{[^}]*\}/)?.[0] ?? '';
    expect(items).toContain('display: flex');
    expect(items).toContain('flex-wrap: wrap');
    expect(items).not.toContain('grid-template-columns');
  });

  test('the selected swatch copies the marker: the same edge, no focus-ring colour', () => {
    const legendCss = readFileSync(new URL('./map-legend.css', import.meta.url), 'utf8');
    const markerCss = readFileSync(
      new URL(import.meta.resolve('@lostgradient/map-marker/components/map-marker/map-marker.css')),
      'utf8',
    );
    const swatch = legendCss.match(/\[data-state='selected'\] \{[^}]*\}/)?.[0] ?? '';
    expect(swatch).toContain('--cinder-border-contrast');
    expect(swatch).not.toContain('ring-color');
    expect(markerCss).toContain('--cinder-border-contrast');
  });
});
