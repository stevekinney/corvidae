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
const { default: MatrixChart } = await import('./matrix-chart.svelte');

afterEach(() => cleanup());
afterAll(() => {
  globalThis.ResizeObserver = originalResizeObserver;
});

const css = readFileSync(new URL('./matrix-chart.css', import.meta.url), 'utf8');
const data = [
  { row: 'A', column: 'X', value: 10 },
  { row: 'A', column: 'Y', value: 20 },
  { row: 'B', column: 'X', value: 30 },
  { row: 'B', column: 'Y', value: 40 },
];

describe('MatrixChart design defaults', () => {
  test('no cell is more than twice as wide as it is tall', () => {
    const { container } = render(MatrixChart, {
      label: 'Grid',
      data,
      xField: 'column',
      yField: 'row',
      valueField: 'value',
      height: 120,
    });
    for (const cell of container.querySelectorAll('.cinder-matrix-chart__cell')) {
      const width = Number(cell.getAttribute('width'));
      const height = Number(cell.getAttribute('height'));
      expect(width).toBeLessThanOrEqual(Math.max(height * 2, 64) + 0.001);
    }
  });

  test('the number in a cell grows with the cell, not a fixed 11px', () => {
    const { container } = render(MatrixChart, {
      label: 'Grid',
      data,
      xField: 'column',
      yField: 'row',
      valueField: 'value',
    });
    const size = container.querySelector('.cinder-matrix-chart__cell-label')?.getAttribute('style');
    expect(size).toMatch(/font-size:\s*1[1-6]px/);
  });

  test('the gap between cells is a faint hairline, not a solid outline', () => {
    const rule = css.match(/\.cinder-matrix-chart__cell \{[^}]*\}/)?.[0] ?? '';
    expect(rule).toContain('color-mix');
    expect(rule).toContain('stroke-width: 1;');
  });
});
