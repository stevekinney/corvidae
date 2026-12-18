/// <reference lib="dom" />
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

class TestResizeObserver {
  observe(): void {}
  disconnect(): void {}
}

const originalResizeObserver = globalThis.ResizeObserver;
globalThis.ResizeObserver = TestResizeObserver as unknown as typeof ResizeObserver;

const { cleanup, render } = await import('@testing-library/svelte');
const { default: LineChart } = await import('./line-chart.svelte');

afterEach(() => cleanup());
afterAll(() => {
  globalThis.ResizeObserver = originalResizeObserver;
});

const css = readFileSync(new URL('./line-chart.css', import.meta.url), 'utf8');
const points = [
  { x: 'Week 1', y: 84 },
  { x: 'Week 2', y: 96 },
];
const twoSeries = [
  { id: 'signups', label: 'Signups', data: points },
  { id: 'activated', label: 'Activated', data: points.map((point) => ({ ...point, y: 40 })) },
];

describe('LineChart design defaults', () => {
  test('a second series is dashed, so series differ by more than hue', () => {
    const { container } = render(LineChart, { label: 'Funnel', series: twoSeries });
    const lines = container.querySelectorAll('.cinder-line-chart__line');
    expect(lines[0]?.getAttribute('stroke-dasharray')).toBeNull();
    expect(lines[1]?.getAttribute('stroke-dasharray')).toBeTruthy();
  });

  test('a lone series stays solid', () => {
    const { container } = render(LineChart, { label: 'Funnel', series: [twoSeries[0]!] });
    expect(
      container.querySelector('.cinder-line-chart__line')?.getAttribute('stroke-dasharray'),
    ).toBeNull();
  });

  test('a loading chart is busy and shows a framed state', () => {
    const { container } = render(LineChart, { label: 'Funnel', series: twoSeries, loading: true });
    expect(container.querySelector('figure')?.getAttribute('aria-busy')).toBe('true');
    expect(container.querySelector('.cinder-chart-state')).not.toBeNull();
  });

  test('legend toggles answer hover and press and meet a 2rem height', () => {
    expect(css).toMatch(/\.cinder-line-chart__legend button:hover/);
    expect(css).toMatch(/\.cinder-line-chart__legend button:active/);
    expect(css).toMatch(/\.cinder-line-chart__legend button \{[^}]*min-block-size: 2rem/);
  });

  test('a visible data table is capped so its label sits near its values', () => {
    const { container } = render(LineChart, {
      label: 'Funnel',
      series: twoSeries,
      dataTableVisibility: 'visible',
    });
    expect(container.querySelector('.cinder-table-scroll.cinder-chart-data-table')).not.toBeNull();
  });
});

describe('LineChart visible data table width', () => {
  test('stops at a readable measure on a wide chart', () => {
    const tableCss = readFileSync(
      new URL('../_internal/chart-data-table.css', import.meta.url),
      'utf8',
    );
    expect(tableCss).toMatch(/\.cinder-chart-data-table \{[^}]*max-inline-size: 40rem/);
  });
});
