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
afterAll(() => {
  globalThis.ResizeObserver = originalResizeObserver;
});

const { cleanup, render } = await import('@testing-library/svelte');
const { default: AreaChart } = await import('./area-chart.svelte');

afterEach(() => cleanup());

const series = [
  {
    id: 'usage',
    label: 'Usage',
    data: [
      { x: 'Jan', y: 30 },
      { x: 'Feb', y: 45 },
      { x: 'Mar', y: 79 },
    ],
  },
];
const css = readFileSync(new URL('./area-chart.css', import.meta.url), 'utf8');

describe('AreaChart design defaults', () => {
  test('value-axis ticks sit on round numbers, not quarters of the data maximum', () => {
    const { container } = render(AreaChart, { label: 'Usage', series });
    const labels = [...container.querySelectorAll('.cinder-area-chart__tick-label')].map((node) =>
      node.textContent?.trim(),
    );
    // 79 / 4 would print 19.75, 39.5, 59.25 and 79.
    expect(labels).toContain('80');
    expect(labels).not.toContain('19.75');
    expect(labels).not.toContain('59.25');
  });

  test('the area runs from the first point to the last, edge to edge', () => {
    const { container } = render(AreaChart, { label: 'Usage', series });
    const path = container.querySelector('.cinder-area-chart__line')?.getAttribute('d') ?? '';
    // The line starts at x = 0 of the plot; with the old half-step padding it started well inside.
    expect(path).toMatch(/^M0(\.0+)?,/);
  });

  test('a loading chart is busy and shows a framed state', () => {
    const { container } = render(AreaChart, { label: 'Usage', series, loading: true });
    expect(container.querySelector('figure')?.getAttribute('aria-busy')).toBe('true');
    expect(container.querySelector('.cinder-chart-state')).not.toBeNull();
  });

  test('legend toggles answer hover and press and strike a hidden series', () => {
    expect(css).toMatch(/\.cinder-area-chart__legend button:hover/);
    expect(css).toMatch(/\.cinder-area-chart__legend button:active/);
    expect(css).toMatch(
      /\.cinder-area-chart__legend button\[aria-pressed='false'\] \{[^}]*text-decoration: line-through/,
    );
  });
});
