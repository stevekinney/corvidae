/// <reference lib="dom" />
import { afterAll, afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

import type { GanttRow } from '../chart.types.ts';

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

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: GanttChart } = await import('./gantt-chart.svelte');

afterEach(() => cleanup());

const rows: GanttRow[] = [
  {
    id: 'build',
    label: 'Build',
    bars: [
      { id: 'lint', label: 'Lint', start: 0, end: 4_000, status: 'succeeded' },
      { id: 'types', label: 'Type check', start: 2_000, end: 9_000, status: 'failed' },
      { id: 'pack', label: 'Package', start: 10_000, end: 10_000, status: 'skipped' },
    ],
  },
  {
    id: 'ship',
    label: 'Ship',
    bars: [{ id: 'deploy', label: 'Deploy', start: 10_000, end: 12_000, status: 'running' }],
  },
];
const base = { label: 'Pipeline', rows, scale: 'elapsed' as const };

const all = (container: HTMLElement, selector: string) => [...container.querySelectorAll(selector)];
const bars = (container: HTMLElement) => all(container, '.cinder-gantt-chart__bar');
const names = (container: HTMLElement) =>
  bars(container).map((element) => element.getAttribute('aria-label'));

describe('GanttChart', () => {
  test('draws one focusable target per bar, named with its times and status', () => {
    const { container } = render(GanttChart, base);
    expect(bars(container).map((element) => element.getAttribute('tabindex'))).toEqual([
      '0',
      '0',
      '0',
      '0',
    ]);
    expect(names(container)[1]).toBe('Type check, Build, 2 s to 9 s, Failed');
  });

  test('puts overlapping bars on separate lanes and the rest on one', () => {
    const { container } = render(GanttChart, base);
    expect(bars(container).map((element) => element.getAttribute('data-cinder-lane'))).toEqual([
      '0',
      '1',
      '0',
      '0',
    ]);
  });

  test('gives each bar the icon of its status, and names each status in use', () => {
    const { container } = render(GanttChart, base);
    for (const element of bars(container)) {
      expect(
        element.querySelector('.cinder-gantt-chart__icon')!.getAttribute('data-cinder-status'),
      ).toBe(element.getAttribute('data-cinder-status'));
    }
    expect(
      all(container, '.cinder-gantt-chart__legend li').map((item) => item.textContent.trim()),
    ).toEqual(['Running', 'Succeeded', 'Failed', 'Skipped']);
  });

  test('has one data table row per bar with its name, start, end and status', () => {
    const { container } = render(GanttChart, base);
    const cells = all(container, 'tbody tr').map((row) =>
      [...row.children].map((cell) => cell.textContent.trim()),
    );
    expect(cells).toHaveLength(4);
    expect(cells[1]).toEqual(['Type check', 'Build', '2 s', '9 s', 'Failed']);
  });

  test('moves between bars with the arrow keys and shows each bar’s readout', async () => {
    const { container } = render(GanttChart, base);
    const [first, second] = bars(container) as HTMLElement[];
    await fireEvent.focus(first!);
    await fireEvent.keyDown(first!, { key: 'ArrowRight' });
    expect(document.activeElement === second).toBe(true);
    const tooltip = document.querySelector('[role="tooltip"]')!;
    for (const text of ['Type check', '2 s', '9 s', 'Failed']) {
      expect(tooltip.textContent).toContain(text);
    }
    await fireEvent.keyDown(second!, { key: 'Escape' });
    expect(second!.hasAttribute('aria-describedby')).toBe(false);
  });

  test('isolates each tick label from the direction of the page', () => {
    const { container } = render(GanttChart, base);
    const labels = all(container, '.cinder-gantt-chart__tick > span');
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) expect(label.firstElementChild?.tagName).toBe('BDI');
  });

  test('labels the time axis in the given zone', () => {
    const { container } = render(GanttChart, {
      label: 'Window',
      scale: 'time',
      timeZone: 'Asia/Tokyo',
      rows: [
        {
          id: 'a',
          label: 'A',
          bars: [
            {
              id: 'a',
              label: 'A',
              start: '2026-06-01T00:00:00Z',
              end: '2026-06-01T02:00:00Z',
              status: 'pending',
            },
          ],
        },
      ],
    });
    // The words between a date and its time differ between ICU builds.
    expect(names(container)[0]).toMatch(
      /^A, A, Jun 1, 2026\D+9:00\s+AM\s+GMT\+9 to Jun 1, 2026\D+11:00\s+AM\s+GMT\+9, Pending$/,
    );
  });

  test('formats ticks with the caller’s format and titles the axis', () => {
    const { container } = render(GanttChart, {
      ...base,
      xAxis: { label: 'Since the push', format: (value) => `t+${Number(value) / 1000}` },
    });
    expect(all(container, '.cinder-gantt-chart__tick')[0]!.textContent).toBe('t+0');
    expect(container.textContent).toContain('Since the push');
  });

  test.each([
    ['empty', { rows: [] }, 'No chart data'],
    ['loading', { loading: true }, 'Loading chart…'],
  ])('shows the %s state', (_, props, text) => {
    const { container } = render(GanttChart, { ...base, ...props });
    expect(container.textContent).toContain(text);
    expect(bars(container)).toHaveLength(0);
  });

  test('names the bar that ends before it starts', () => {
    expect(() =>
      render(GanttChart, {
        ...base,
        rows: [
          {
            id: 'a',
            label: 'A',
            bars: [{ id: 'bad', label: 'Bad', start: 2, end: 1, status: 'failed' }],
          },
        ],
      }),
    ).toThrow(/rule=end-before-start .*bar="bad"/);
  });
});
