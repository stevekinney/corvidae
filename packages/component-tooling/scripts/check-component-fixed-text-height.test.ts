/**
 * Tests for the fixed-height text ratchet: what the heuristic flags, what it leaves alone, and how
 * the baseline can only shrink.
 */
import { describe, expect, test } from 'bun:test';

import { compareToBaseline, fixedTextHeightSites } from './check-component-fixed-text-height.ts';

describe('fixedTextHeightSites', () => {
  test('flags a fixed block-size or height on a box that holds text', () => {
    expect(fixedTextHeightSites('.cinder-nav { height: 3.5rem; }')).toEqual([
      '.cinder-nav | height',
    ]);
    expect(
      fixedTextHeightSites(".cinder-fab[data-size='sm'] { block-size: var(--space-10); }"),
    ).toEqual([".cinder-fab[data-size='sm'] | block-size"]);
    expect(fixedTextHeightSites('.cinder-kbd { height: 1.6em; }')).toHaveLength(1);
  });

  test('leaves min-block-size alone, because that is the fix', () => {
    expect(fixedTextHeightSites('.cinder-nav { min-block-size: 3.5rem; }')).toEqual([]);
  });

  test('ignores icons, spinners, dots, tracks, images and other boxes that hold no text', () => {
    for (const selector of [
      '.cinder-alert__icon',
      '.cinder-banner__icon > :where(svg)',
      '.cinder-button > svg',
      '.cinder-spinner',
      '.cinder-meter__track',
      '.cinder-status-dot__indicator',
      '.cinder-avatar__image',
      '.cinder-slider__thumb',
      '.cinder-chip__remove',
    ]) {
      expect(fixedTextHeightSites(`${selector} { block-size: 1.25rem; }`), selector).toEqual([]);
    }
  });

  test('ignores flexible, hairline and tiny values and generated boxes', () => {
    expect(fixedTextHeightSites('.cinder-card { block-size: 100%; }')).toEqual([]);
    expect(fixedTextHeightSites('.cinder-sheet { height: calc(90dvh - 1rem); }')).toEqual([]);
    expect(fixedTextHeightSites('.cinder-note { block-size: 1lh; }')).toEqual([]);
    expect(fixedTextHeightSites('.cinder-note { block-size: auto; }')).toEqual([]);
    expect(fixedTextHeightSites('.cinder-note { block-size: 1px; }')).toEqual([]);
    expect(fixedTextHeightSites('.cinder-note { block-size: 0.5rem; }')).toEqual([]);
    expect(fixedTextHeightSites('.cinder-divider { height: var(--cinder-border-width); }')).toEqual(
      [],
    );
    expect(fixedTextHeightSites('.cinder-note::after { block-size: 3rem; }')).toEqual([]);
    expect(
      fixedTextHeightSites('[data-cinder-icon-only].cinder-note { block-size: 2rem; }'),
    ).toEqual([]);
    expect(
      fixedTextHeightSites('.cinder-grid[data-virtualized] .cinder-row { block-size: 44px; }'),
    ).toEqual([]);
  });

  test('sees a rule nested in an at-rule', () => {
    expect(
      fixedTextHeightSites('@media (any-pointer: coarse) { .cinder-nav { block-size: 2.75rem; } }'),
    ).toEqual(['.cinder-nav | block-size']);
  });
});

describe('compareToBaseline', () => {
  const baseline = { 'a.css': ['.a | height', '.a | height', '.b | block-size'] };

  test('passes when nothing changed', () => {
    expect(compareToBaseline(baseline, baseline)).toEqual({ added: [], removed: [] });
  });

  test('reports a new site and a repeated site the baseline does not hold', () => {
    const current = { 'a.css': [...baseline['a.css'], '.c | height', '.a | height'] };
    expect(compareToBaseline(current, baseline).added).toEqual([
      'a.css: .c | height',
      'a.css: .a | height',
    ]);
  });

  test('reports a baseline entry that is gone, so the list can only shrink', () => {
    expect(
      compareToBaseline({ 'a.css': ['.a | height', '.a | height'] }, baseline).removed,
    ).toEqual(['a.css: .b | block-size']);
  });

  test('reports a new file', () => {
    expect(compareToBaseline({ ...baseline, 'z.css': ['.z | height'] }, baseline).added).toEqual([
      'z.css: .z | height',
    ]);
  });
});
