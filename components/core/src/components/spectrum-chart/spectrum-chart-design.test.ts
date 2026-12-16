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

const { cleanup, render } = await import('@testing-library/svelte');
const { default: SpectrumChart } = await import('./spectrum-chart.svelte');

afterEach(() => cleanup());
afterAll(() => {
  globalThis.ResizeObserver = originalResizeObserver;
});

const manyBins = Array.from({ length: 12 }, (_, index) => ({
  label: `${(index + 1) * 110} Hz`,
  value: index === 0 ? 0.95 : 0.1,
}));

describe('SpectrumChart design defaults', () => {
  test('magnitude ticks sit on round numbers, not quarters of the maximum', () => {
    const { container } = render(SpectrumChart, { label: 'Spectrum', bins: manyBins });
    const labels = [...container.querySelectorAll('.cinder-spectrum-chart__tick-label')].map(
      (node) => node.textContent?.trim(),
    );
    // 0.95 / 4 would print 0.24, 0.48 and 0.71.
    expect(labels).toContain('0.2');
    expect(labels).toContain('1');
    expect(labels).not.toContain('0.24');
  });

  test('the axis runs to the top tick, so the tallest bar leaves headroom below it', () => {
    const { container } = render(SpectrumChart, { label: 'Spectrum', bins: manyBins });
    const topBar = container.querySelector('.cinder-spectrum-chart__bar');
    // A 0.95 maximum on a 0..1 axis: the bar's top edge sits below the plot's top (y = 0).
    expect(Number(topBar?.getAttribute('y'))).toBeGreaterThan(0);
  });

  test('frequency labels thin out so neighbours do not touch', () => {
    const { container } = render(SpectrumChart, { label: 'Spectrum', bins: manyBins });
    const shown = [...container.querySelectorAll('.cinder-spectrum-chart__tick-label')].filter(
      (node) => (node.textContent ?? '').endsWith('Hz'),
    );
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.length).toBeLessThan(manyBins.length);
  });

  test('the default height follows the width and never drops below 200px', () => {
    const { container } = render(SpectrumChart, { label: 'Spectrum', bins: manyBins });
    const viewport = container.querySelector<HTMLElement>('.cinder-spectrum-chart__viewport');
    // The test width is 400px, a third of which is under the 200px floor.
    expect(viewport?.style.height).toBe('200px');
  });

  test('an explicit height is respected as given', () => {
    const { container } = render(SpectrumChart, { label: 'Spectrum', bins: manyBins, height: 120 });
    expect(
      container.querySelector<HTMLElement>('.cinder-spectrum-chart__viewport')?.style.height,
    ).toBe('120px');
  });

  test('the visible data table is a styled Cinder table that spans the chart', () => {
    const { container } = render(SpectrumChart, {
      label: 'Spectrum',
      bins: manyBins,
      dataTableVisibility: 'visible',
    });
    expect(container.querySelector('.cinder-table-scroll.cinder-chart-data-table')).not.toBeNull();
    expect(container.querySelector('table')?.classList.contains('cinder-table')).toBe(true);
  });
});
