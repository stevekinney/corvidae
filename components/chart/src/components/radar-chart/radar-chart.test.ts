/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { createRawSnippet } = await import('svelte');
const { default: RadarChart } = await import('./radar-chart.svelte');

afterEach(() => cleanup());

const axes = [
  { id: 'speed', label: 'Speed' },
  { id: 'reliability', label: 'Reliability' },
  { id: 'comfort', label: 'Comfort' },
  { id: 'safety', label: 'Safety' },
];
const series = [
  { id: 'a', label: 'Product A', values: { speed: 73, reliability: 40, comfort: 20, safety: 10 } },
  { id: 'b', label: 'Product B', values: { speed: 10, reliability: 50, comfort: 60, safety: 30 } },
];
const css = readFileSync(new URL('./radar-chart.css', import.meta.url), 'utf8');

describe('RadarChart', () => {
  test('renders an area and an outline polygon per visible series and `levels` grid rings', () => {
    const { container } = render(RadarChart, { label: 'Compare', axes, series });
    expect(container.querySelectorAll('.cinder-radar-chart__area')).toHaveLength(2);
    expect(container.querySelectorAll('.cinder-radar-chart__outline')).toHaveLength(2);
    expect(container.querySelectorAll('.cinder-radar-chart__ring')).toHaveLength(4);
  });

  test('honours a custom number of levels', () => {
    const { container } = render(RadarChart, { label: 'Compare', axes, series, levels: 6 });
    expect(container.querySelectorAll('.cinder-radar-chart__ring')).toHaveLength(6);
  });

  test('draws one spoke and one axis label per axis with the first axis at the top', () => {
    const { container } = render(RadarChart, { label: 'Compare', axes, series });
    expect(container.querySelectorAll('.cinder-radar-chart__spoke')).toHaveLength(4);
    const labels = container.querySelectorAll('.cinder-radar-chart__axis-label');
    expect(labels).toHaveLength(4);
    const firstY = Number(labels[0]!.getAttribute('y'));
    const secondY = Number(labels[1]!.getAttribute('y'));
    expect(firstY).toBeLessThan(160);
    expect(firstY).toBeLessThan(secondY);
  });

  test('rounds the default maximum up and labels the outer ring with it', () => {
    const { container } = render(RadarChart, { label: 'Compare', axes, series });
    const ringLabels = [...container.querySelectorAll('.cinder-radar-chart__ring-label')].map(
      (node) => node.textContent,
    );
    expect(ringLabels.at(-1)).toBe('100');
    expect(ringLabels).toHaveLength(4);
  });

  test('a small plot keeps only the outer ring value so no series edge can cross a crowded scale', () => {
    const { container } = render(RadarChart, { label: 'Compare', axes, series, height: 140 });
    const ringLabels = [...container.querySelectorAll('.cinder-radar-chart__ring-label')].map(
      (node) => node.textContent,
    );
    expect(ringLabels).toEqual(['100']);
  });

  test('an explicit max overrides and values above it clamp to the outer ring while the table is truthful', () => {
    const { container, getByRole } = render(RadarChart, {
      label: 'Compare',
      axes,
      series: [
        { id: 'a', label: 'A', values: { speed: 500, reliability: 0, comfort: 0, safety: 0 } },
      ],
      max: 100,
    });
    const outer = container
      .querySelectorAll('.cinder-radar-chart__ring')[3]!
      .getAttribute('points')!;
    const outline = container
      .querySelector('.cinder-radar-chart__outline')!
      .getAttribute('points')!;
    expect(outline.split(' ')[0]).toBe(outer.split(' ')[0]);
    expect(getByRole('table').textContent).toContain('500');
  });

  test('colours series through inline styles by series index and lets color win', () => {
    const { container } = render(RadarChart, {
      label: 'Compare',
      axes,
      series: [series[0]!, { ...series[1]!, color: 'rebeccapurple' }],
    });
    const outlines = [
      ...container.querySelectorAll<SVGPolygonElement>('.cinder-radar-chart__outline'),
    ];
    expect(outlines.map((node) => node.style.getPropertyValue('stroke'))).toEqual([
      'var(--cinder-chart-series-1)',
      'rebeccapurple',
    ]);
    const areas = [...container.querySelectorAll<SVGPolygonElement>('.cinder-radar-chart__area')];
    expect(areas[0]!.style.getPropertyValue('fill')).toBe('var(--cinder-chart-series-1)');
    expect(css).not.toMatch(/\.cinder-radar-chart__(outline|area)\s*\{[^}]*\b(stroke|fill):/);
  });

  test('shows a legend for two or more series that toggles series and the bound ids', async () => {
    const { container, getAllByRole } = render(RadarChart, {
      label: 'Compare',
      axes,
      series,
      hiddenSeriesIds: [],
    });
    const buttons = getAllByRole('button');
    expect(buttons).toHaveLength(2);
    expect(buttons[0]!.getAttribute('aria-pressed')).toBe('true');
    await fireEvent.click(buttons[0]!);
    expect(buttons[0]!.getAttribute('aria-pressed')).toBe('false');
    expect(container.querySelectorAll('.cinder-radar-chart__outline')).toHaveLength(1);
    expect(container.querySelector('[data-cinder-series-id="a"]')).toBeNull();
    expect(container.querySelector('table')!.textContent).toContain('Product A');
  });

  test('hides the legend for a single series and for legendPosition none', () => {
    const single = render(RadarChart, { label: 'Compare', axes, series: [series[0]!] });
    expect(single.container.querySelector('.cinder-radar-chart__legend')).toBeNull();
    cleanup();
    const none = render(RadarChart, { label: 'Compare', axes, series, legendPosition: 'none' });
    expect(none.container.querySelector('.cinder-radar-chart__legend')).toBeNull();
  });

  test('provides a data table with axes as rows and an em dash for missing values', () => {
    const { container } = render(RadarChart, {
      label: 'Compare',
      axes,
      series: [{ id: 'a', label: 'A', values: { speed: 1, comfort: null, ignored: 9 } }],
    });
    const table = container.querySelector('table')!;
    expect(table.querySelector('caption')!.textContent).toBe('Compare');
    expect([...table.querySelectorAll('thead th')].map((cell) => cell.textContent?.trim())).toEqual(
      ['Axis', 'A'],
    );
    const rows = [...table.querySelectorAll('tbody tr')].map((row) =>
      [...row.querySelectorAll('th, td')].map((cell) => cell.textContent),
    );
    expect(rows).toEqual([
      ['Speed', '1'],
      ['Reliability', '—'],
      ['Comfort', '—'],
      ['Safety', '—'],
    ]);
  });

  test('controls data table visibility', () => {
    const base = { label: 'Compare', axes, series };
    expect(
      render(RadarChart, base).container.querySelector('table')!.closest('.cinder-sr-only'),
    ).not.toBeNull();
    cleanup();
    expect(
      render(RadarChart, { ...base, dataTableVisibility: 'visible' }).container.querySelector(
        'table',
      )!.className,
    ).not.toContain('cinder-sr-only');
    cleanup();
    expect(
      render(RadarChart, { ...base, dataTableVisibility: 'hidden' }).container.querySelector(
        'table',
      ),
    ).toBeNull();
  });

  test('names the chart as an image and wires the description', () => {
    const { container } = render(RadarChart, {
      label: 'Compare',
      description: 'Two products',
      axes,
      series,
    });
    const svg = container.querySelector('svg')!;
    expect(svg.getAttribute('role')).toBe('img');
    expect(svg.getAttribute('aria-label')).toBe('Compare');
    const describedBy = svg.getAttribute('aria-describedby')!;
    expect(container.querySelector(`#${CSS.escape(describedBy)}`)!.textContent).toBe(
      'Two products',
    );
    for (const group of container.querySelectorAll('svg g')) {
      expect(group.getAttribute('aria-hidden')).toBe('true');
    }
  });

  test('throws with the rule format for invalid input', () => {
    const duplicateSeries = [series[0]!, { ...series[1]!, id: 'a' }];
    expect(() => render(RadarChart, { label: 'x', axes, series: duplicateSeries })).toThrow(
      '[cinder/radar-chart] rule=duplicate-series-id',
    );
    cleanup();
    expect(() => render(RadarChart, { label: 'x', axes: [...axes, axes[0]!], series })).toThrow(
      '[cinder/radar-chart] rule=duplicate-axis-id',
    );
    cleanup();
    for (const max of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => render(RadarChart, { label: 'x', axes, series, max })).toThrow(
        '[cinder/radar-chart] rule=invalid-max',
      );
      cleanup();
    }
    for (const levels of [0, 1.5, -2]) {
      expect(() => render(RadarChart, { label: 'x', axes, series, levels })).toThrow(
        '[cinder/radar-chart] rule=invalid-levels',
      );
      cleanup();
    }
  });

  test('shows the empty state for fewer than three axes or no series, and a custom empty snippet', () => {
    const fewAxes = render(RadarChart, { label: 'x', axes: axes.slice(0, 2), series });
    expect(fewAxes.container.textContent).toContain('No chart data');
    expect(fewAxes.container.querySelector('.cinder-radar-chart__outline')).toBeNull();
    cleanup();
    const empty = createRawSnippet(() => ({ render: () => '<span>Nothing here</span>' }));
    const noSeries = render(RadarChart, { label: 'x', axes, series: [], empty });
    expect(noSeries.container.textContent).toContain('Nothing here');
  });

  test('shows loading content or the default loading text', () => {
    expect(
      render(RadarChart, { label: 'x', axes, series, loading: true }).container.textContent,
    ).toContain('Loading chart…');
    cleanup();
    const loadingContent = createRawSnippet(() => ({ render: () => '<span>Please wait</span>' }));
    expect(
      render(RadarChart, { label: 'x', axes, series, loading: true, loadingContent }).container
        .textContent,
    ).toContain('Please wait');
  });

  test('never emits NaN for missing, negative or non-finite values', () => {
    const { container } = render(RadarChart, {
      label: 'x',
      axes,
      series: [
        {
          id: 'a',
          label: 'A',
          values: {
            speed: Number.NaN,
            reliability: Number.POSITIVE_INFINITY,
            comfort: -5,
            safety: null,
          },
        },
      ],
    });
    for (const polygon of container.querySelectorAll('polygon')) {
      expect(polygon.getAttribute('points')).not.toContain('NaN');
    }
    expect(container.querySelectorAll('.cinder-radar-chart__point')).toHaveLength(1);
  });

  test('renders no tooltip targets by default and shows the active vertex when enabled', async () => {
    const off = render(RadarChart, { label: 'x', axes, series });
    expect(off.container.querySelectorAll('[data-cinder-target-id]')).toHaveLength(0);
    cleanup();
    const { getByRole, queryByText } = render(RadarChart, {
      label: 'x',
      axes,
      series,
      tooltip: true,
    });
    expect(queryByText('Speed: 73')).toBeNull();
    await fireEvent.focus(getByRole('img', { name: 'Product A, Speed, 73' }));
    expect(queryByText('Speed: 73')).toBeTruthy();
    await fireEvent.keyDown(getByRole('img', { name: 'Product A, Speed, 73' }), {
      key: 'Escape',
    });
    expect(queryByText('Speed: 73')).toBeNull();
  });

  test('lets the SVG overflow so labels are never clipped by the viewport', () => {
    expect(css).toMatch(/\.cinder-radar-chart svg\s*\{[^}]*overflow:\s*visible/);
  });
});
