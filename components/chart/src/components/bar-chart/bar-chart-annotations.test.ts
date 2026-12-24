/// <reference lib="dom" />
import { afterAll, afterEach, describe, expect, spyOn, test } from 'bun:test';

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
  { week: 'Week 1', open: 20, closed: 40 },
  { week: 'Week 2', open: 60, closed: 90 },
];
const series = [
  { id: 'open', label: 'Open', valueKey: 'open' },
  { id: 'closed', label: 'Closed', valueKey: 'closed' },
];
const base = { label: 'Tickets', data, categoryKey: 'week', series };

const lines = (container: HTMLElement) => [
  ...container.querySelectorAll('.cinder-chart-annotations__reference-line'),
];
const bars = (container: HTMLElement) => [
  ...container.querySelectorAll('rect.cinder-bar-chart__bar'),
];
const targets = (container: HTMLElement) => [
  ...container.querySelectorAll('[role="img"][tabindex="0"]'),
];
const tableText = (container: HTMLElement) =>
  [...container.querySelectorAll('tbody tr')].map((row) =>
    [...row.children].map((cell) => cell.textContent?.trim()),
  );

describe('BarChart reference lines', () => {
  test('on vertical bars y is the value and x takes a category', () => {
    const { container } = render(BarChart, {
      ...base,
      referenceLines: [
        { axis: 'y', value: 50, label: 'Target', lineStyle: 'dashed' },
        { axis: 'x', value: 'Week 2', label: 'Launch', lineStyle: 'solid' },
      ],
    });

    const [target, launch] = lines(container);
    expect(target?.getAttribute('y1')).toBe(target?.getAttribute('y2') ?? '');
    expect(launch?.getAttribute('x1')).toBe(launch?.getAttribute('x2') ?? '');
    expect(tableText(container).slice(-2)).toEqual([
      ['Reference line: Target', '', '50'],
      ['Reference line: Launch at Week 2', '', ''],
    ]);
  });

  test('on horizontal bars the value axis is x', () => {
    const { container } = render(BarChart, {
      ...base,
      orientation: 'horizontal',
      referenceLines: [
        { axis: 'x', value: 200, label: 'Target', lineStyle: 'dashed' },
        { axis: 'y', value: 'Week 1', label: 'Launch', lineStyle: 'solid' },
      ],
    });

    const [target, launch] = lines(container);
    expect(target?.getAttribute('x1')).toBe(target?.getAttribute('x2') ?? '');
    expect(launch?.getAttribute('y1')).toBe(launch?.getAttribute('y2') ?? '');
    expect([...container.querySelectorAll('text')].map((text) => text.textContent)).toContain(
      '200',
    );
  });

  test('warns and draws nothing for an unknown category', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { container } = render(BarChart, {
        ...base,
        referenceLines: [{ axis: 'x', value: 'Week 9', label: 'Launch', lineStyle: 'solid' }],
      });
      expect(lines(container)).toHaveLength(0);
      expect(String(warn.mock.calls[0]?.[0])).toContain('its category is not in the data');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('BarChart value range', () => {
  test('cuts bars at the limit, squaring the cut end, and drops those wholly outside', () => {
    const { container } = render(BarChart, { ...base, yAxis: { minimum: 30, maximum: 60 } });

    // 20 is below the range; 40 and 60 fit; 90 is cut at the top.
    expect(bars(container)).toHaveLength(3);
    const cut = bars(container).find(
      (bar) =>
        bar.getAttribute('data-cinder-series') === 'closed' &&
        bar.getAttribute('data-cinder-category') === 'Week 2',
    );
    expect(cut?.getAttribute('y')).toBe('0');
    expect(cut?.hasAttribute('data-cinder-rounded-end')).toBe(false);
    expect(targets(container)).toHaveLength(3);
    expect(tableText(container)).toHaveLength(4);
  });

  test('cuts a stack at the limit', () => {
    const { container } = render(BarChart, { ...base, mode: 'stacked', yAxis: { maximum: 50 } });

    expect(bars(container)).toHaveLength(3);
    for (const bar of bars(container)) {
      expect(Number(bar.getAttribute('y'))).toBeGreaterThanOrEqual(0);
    }
  });

  test('applies to the x axis of horizontal bars', () => {
    const { container } = render(BarChart, {
      ...base,
      orientation: 'horizontal',
      xAxis: { maximum: 50 },
    });

    const viewBox = container.querySelector('svg')?.getAttribute('viewBox');
    expect(viewBox).toBeTruthy();
    for (const bar of bars(container)) {
      expect(Number(bar.getAttribute('width'))).toBeLessThanOrEqual(640);
    }
    expect([...container.querySelectorAll('text')].map((text) => text.textContent)).not.toContain(
      '80',
    );
  });

  test('renders when every formatted label and caller label is the same', () => {
    const line = { axis: 'y', value: 50, label: 'Same', lineStyle: 'solid' } as const;
    const { container } = render(BarChart, {
      ...base,
      series: series.map((item) => ({ ...item, label: 'Same' })),
      xAxis: { format: () => 'x' },
      yAxis: { format: () => 'y' },
      referenceLines: [line, line],
    });

    expect(lines(container)).toHaveLength(2);
  });

  test('rejects a range on the category axis, naming it', () => {
    expect(() => render(BarChart, { ...base, xAxis: { minimum: 1 } })).toThrow(
      'rule=axis-range-on-category-axis axis=xAxis',
    );
    expect(() =>
      render(BarChart, { ...base, orientation: 'horizontal', yAxis: { maximum: 1 } }),
    ).toThrow('rule=axis-range-on-category-axis axis=yAxis');
  });
});
