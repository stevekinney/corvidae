/// <reference lib="dom" />
import { afterAll, afterEach, describe, expect, test } from 'bun:test';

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
const { default: LineChart } = await import('./line-chart.svelte');
afterEach(() => cleanup());

describe('LineChart', () => {
  test('bounds dense fallback rows and discloses sampling in the caption', () => {
    const { container } = render(LineChart, {
      label: 'Dense signal',
      dataTableCaption: 'Dense values',
      series: [
        {
          id: 'signal',
          label: 'Signal',
          data: Array.from({ length: 2_001 }, (_, index) => ({ x: index, y: index % 17 })),
        },
      ],
    });

    expect(container.querySelectorAll('tbody tr')).toHaveLength(2_000);
    expect(container.querySelector('table caption')?.textContent).toBe(
      'Dense values (showing 2000 of 2001 data points)',
    );
  });
});
