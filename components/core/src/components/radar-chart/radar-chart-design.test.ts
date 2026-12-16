/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { setupHappyDom } from '@lostgradient/testing';
import { layoutRadar } from './radar-chart-geometry.ts';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: RadarChart } = await import('./radar-chart.svelte');

afterEach(() => cleanup());

const axes = [
  { id: 'speed', label: 'Speed' },
  { id: 'reliability', label: 'Reliability' },
  { id: 'comfort', label: 'Comfort' },
  { id: 'safety', label: 'Safety' },
];
const oneSeries = [
  { id: 'a', label: 'Product A', values: { speed: 73, reliability: 40, comfort: 20, safety: 10 } },
];
const threeSeries = [
  ...oneSeries,
  { id: 'b', label: 'Product B', values: { speed: 10, reliability: 50, comfort: 60, safety: 30 } },
  { id: 'c', label: 'Product C', values: { speed: 30, reliability: 20, comfort: 40, safety: 90 } },
];
const css = readFileSync(new URL('./radar-chart.css', import.meta.url), 'utf8');

describe('RadarChart design defaults', () => {
  test('axis labels take a colour, never the font-size token that made the fill invalid', () => {
    const rule = css.match(/\.cinder-radar-chart__axis-label \{[^}]*\}/)?.[0] ?? '';
    expect(rule).toContain('fill: var(--_cinder-chart-muted, currentColor)');
    expect(rule).not.toMatch(/fill:\s*var\(--cinder-text-secondary\)/);
  });

  test('scale numbers are drawn above the series and carry a surface-coloured halo', () => {
    const { container } = render(RadarChart, { label: 'Compare', axes, series: threeSeries });
    const label = container.querySelector('.cinder-radar-chart__ring-label')!;
    const outline = container.querySelector('.cinder-radar-chart__outline')!;
    // Later in document order paints above: a series edge must not run over the number.
    expect(outline.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const rule = css.match(/\.cinder-radar-chart__ring-label \{[^}]*\}/)?.[0] ?? '';
    expect(rule).toContain('paint-order: stroke');
    expect(rule).toContain('stroke: var(--_cinder-chart-background, var(--cinder-surface-canvas))');
  });

  test('scale labels sit between the first two spokes, clear of the first axis label', () => {
    const { container } = render(RadarChart, { label: 'Compare', axes, series: oneSeries });
    const centreX = Number(
      container.querySelector('.cinder-radar-chart__spoke')?.getAttribute('x1'),
    );
    const firstLabel = container.querySelector('.cinder-radar-chart__ring-label');
    expect(Number(firstLabel?.getAttribute('x'))).toBeGreaterThan(centreX + 4);
  });

  test('overlapping series draw fainter fills than a single series', () => {
    const single = render(RadarChart, { label: 'One', axes, series: oneSeries });
    const singleOpacity = single.container
      .querySelector('.cinder-radar-chart__area')
      ?.getAttribute('fill-opacity');
    cleanup();
    const many = render(RadarChart, { label: 'Three', axes, series: threeSeries });
    const manyOpacity = many.container
      .querySelector('.cinder-radar-chart__area')
      ?.getAttribute('fill-opacity');
    expect(Number(manyOpacity)).toBeLessThan(Number(singleOpacity));
  });

  test('the visually hidden data table leaves no empty scroll region in the tab order', () => {
    const { container } = render(RadarChart, { label: 'Compare', axes, series: oneSeries });
    expect(container.querySelector('.cinder-sr-only table')).not.toBeNull();
    expect(container.querySelector('.cinder-table-scroll')).toBeNull();
  });

  test('a narrow container asks for less height than the requested plot height', () => {
    const labels = ['Speed', 'Reliability', 'Comfort', 'Safety', 'Efficiency'];
    const narrow = layoutRadar({ width: 325, height: 320, axisLabels: labels });
    expect(narrow.height).toBeLessThan(320);
    expect(narrow.centerY).toBe(narrow.height / 2);
    const wide = layoutRadar({ width: 900, height: 320, axisLabels: labels });
    expect(wide.height).toBe(320);
  });
});
