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
const { default: BarChart } = await import('./bar-chart.svelte');

afterEach(() => cleanup());

const data = [
  { month: 'Jan', current: 41 },
  { month: 'Feb', current: 30 },
];
const css = readFileSync(new URL('./bar-chart.css', import.meta.url), 'utf8');

describe('BarChart design defaults', () => {
  test('value-axis ticks sit on round numbers, not quarters of the data maximum', () => {
    const { container } = render(BarChart, {
      label: 'Usage',
      data,
      categoryKey: 'month',
      series: [{ id: 'current', label: 'Current', valueKey: 'current' }],
    });
    const labels = [...container.querySelectorAll('.cinder-bar-chart__tick-label')].map((node) =>
      node.textContent?.trim(),
    );
    // 41 / 4 would print 10.25, 20.5 and 30.75.
    expect(labels).toContain('50');
    expect(labels).not.toContain('10.25');
    expect(labels).not.toContain('30.75');
  });

  test('a loading chart is busy and shows a framed state', () => {
    const { container } = render(BarChart, {
      label: 'Usage',
      data,
      categoryKey: 'month',
      series: [{ id: 'current', label: 'Current', valueKey: 'current' }],
      loading: true,
    });
    expect(container.querySelector('figure')?.getAttribute('aria-busy')).toBe('true');
    expect(container.querySelector('.cinder-chart-state')).not.toBeNull();
  });

  test('legend toggles answer hover and press', () => {
    expect(css).toMatch(/\.cinder-bar-chart__legend button:hover/);
    expect(css).toMatch(/\.cinder-bar-chart__legend button:active/);
  });
});
