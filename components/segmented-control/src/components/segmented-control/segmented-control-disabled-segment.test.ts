/**
 * Loupe audit round two, 2026-12-16: a single disabled segment that was also the chosen one kept
 * the raised, ringed pill of an active choice (a 1.19:1 edge beside enabled segments), so a
 * disabled Fields segment read as pressed. It takes the flat disabled fill and edge a wholly
 * disabled control already takes. happy-dom has no layout engine, so the stylesheet is pinned.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';

const css = readFileSync(new URL('./segmented-control.css', import.meta.url), 'utf8');

const selector = `.cinder-segmented-control:not([data-cinder-variant='tablist'])
    .cinder-segmented-control-option:is(:disabled, [aria-disabled='true']):is(
      [data-cinder-selected],
      [data-cinder-current],
      [data-cinder-pressed]
    )`;

describe('SegmentedControl disabled chosen segment', () => {
  test('a disabled chosen segment is flat: the disabled fill and the disabled edge', () => {
    expect(css).toContain(selector);
    const rule = declarationsFor(css, selector.replace(/\s+/g, ' '));
    expect(rule.get('background')).toBe(
      'var(--_cinder-segmented-control-disabled-pill, var(--cinder-fill-disabled))',
    );
    // The flat edge is drawn only while the segment is not keyboard focused: a focused segment
    // shows the focus ring instead, so a disabled choice that can take focus still shows where it is.
    const edge = `${selector}:not(:focus-visible, :has(> :focus-visible))`;
    expect(css).toContain(edge);
    expect(declarationsFor(css, edge.replace(/\s+/g, ' ')).get('box-shadow')).toBe(
      'var(--_cinder-segmented-control-disabled-edge)',
    );
  });

  test('the disabled edge shares the track perimeter, and stays inside where there is no track', () => {
    const edge = '--_cinder-segmented-control-disabled-edge';
    const line =
      '0 0 0 var(--cinder-border-width) var(--_cinder-segmented-control-disabled-edge-color, var(--cinder-control-border-disabled))';
    const values = [...css.matchAll(new RegExp(`([^{}]+)\\{\\s*${edge}: ([^;]+);`, 'g'))].map(
      ([, scope, value]) => [
        scope!.replace(/\/\*[\s\S]*?\*\//g, '').trim(),
        value!.replace(/\s+/g, ' '),
      ],
    );
    expect(values).toEqual([
      ['.cinder-segmented-control', line],
      [
        '.cinder-segmented-control[data-cinder-detached],\n  .cinder-segmented-control-option[data-cinder-pressed]',
        `inset ${line}`,
      ],
    ]);
  });
});
