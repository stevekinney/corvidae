/// <reference lib="dom" />
import { afterAll, afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

import type { DotPlotSeries } from '../chart.types.ts';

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
const { default: DotPlot } = await import('./dot-plot.svelte');

afterEach(() => cleanup());

const categories = ['Before', 'After', 'Later'];
const observations = [
  { category: 'Before', value: 10, pairId: 'a' },
  { category: 'After', value: 30, pairId: 'a' },
  { category: 'Before', value: 20, pairId: 'b' },
  { category: 'After', value: 50 },
];
const series: DotPlotSeries[] = [{ id: 'time', label: 'Response time', observations }];
const base = { label: 'Latency', categories, series };

const all = (container: HTMLElement, selector: string) => [...container.querySelectorAll(selector)];
const dots = (container: HTMLElement) => all(container, '.cinder-dot-plot__dot');
const links = (container: HTMLElement) => all(container, '.cinder-dot-plot__link');
const targets = (container: HTMLElement) => all(container, '.cinder-dot-plot__focus-target');
const names = (container: HTMLElement) =>
  targets(container).map((target) => target.getAttribute('aria-label'));
const rows = (container: HTMLElement) =>
  all(container, 'tbody tr').map((row) =>
    [...row.children].map((cell) => cell.textContent?.trim()),
  );
const percent = (element: Element, attribute: string) =>
  Number.parseFloat(element.getAttribute(attribute)!);

describe('DotPlot marks', () => {
  test('draws one dot for each observation', () => {
    const { container } = render(DotPlot, base);
    expect(dots(container)).toHaveLength(observations.length);
  });

  test('spreads ten equal values sideways to ten distinct centers', () => {
    const { container } = render(DotPlot, {
      label: 'Ties',
      categories: ['Only', 'Other', 'Third', 'Fourth', 'Fifth'],
      series: [
        {
          id: 'ties',
          label: 'Ties',
          observations: Array.from({ length: 10 }, () => ({ category: 'Only', value: 5 })),
        },
      ],
    });
    const drawn = dots(container);
    expect(drawn).toHaveLength(10);
    const centers = drawn.map((dot) => `${percent(dot, 'cx')},${percent(dot, 'cy')}`);
    expect(new Set(centers).size).toBe(10);
    // Every dot stays inside its own category, the first fifth of the plot.
    for (const dot of drawn) {
      expect(percent(dot, 'cx')).toBeGreaterThan(0);
      expect(percent(dot, 'cx')).toBeLessThan(20);
    }
  });

  test('keeps series of one category side by side', () => {
    const { container } = render(DotPlot, {
      ...base,
      series: ['a', 'b'].map((id) => ({
        id,
        label: id,
        observations: [{ category: 'Before', value: 1 }],
      })),
    });
    const [first, second] = dots(container).map((dot) => percent(dot, 'cx'));
    expect(first!).toBeLessThan(second!);
  });

  test('joins a pair across neighboring categories with one line, and no other', () => {
    const { container } = render(DotPlot, base);
    // Pair "a" has two observations, pair "b" one.
    expect(links(container)).toHaveLength(1);
  });

  test('joins a chain once per neighboring step and skips a gap', () => {
    const chain = (pairId: string, ...held: string[]) =>
      held.map((category) => ({ category, value: 1, pairId }));
    const { container } = render(DotPlot, {
      ...base,
      series: [
        {
          id: 'a',
          label: 'A',
          observations: [
            ...chain('chain', 'Before', 'After', 'Later'),
            ...chain('gap', 'Before', 'Later'),
          ],
        },
      ],
    });
    expect(links(container)).toHaveLength(2);
  });

  test('never joins one series to another', () => {
    const { container } = render(DotPlot, {
      ...base,
      series: ['Before', 'After'].map((category) => ({
        id: category,
        label: category,
        observations: [{ category, value: 1, pairId: 'same' }],
      })),
    });
    expect(links(container)).toHaveLength(0);
  });

  test('draws an estimate as a point with a capped interval', () => {
    const { container } = render(DotPlot, {
      ...base,
      series: [
        { id: 'a', label: 'A', estimates: [{ category: 'After', value: 5, low: 2, high: 9 }] },
      ],
    });
    expect(all(container, '.cinder-dot-plot__point')).toHaveLength(1);
    expect(all(container, '.cinder-dot-plot__interval')).toHaveLength(1);
    expect(all(container, '.cinder-dot-plot__cap')).toHaveLength(2);
  });

  test('accepts an interval of no width', () => {
    const { container } = render(DotPlot, {
      ...base,
      series: [
        { id: 'a', label: 'A', estimates: [{ category: 'After', value: 5, low: 5, high: 5 }] },
      ],
    });
    expect(all(container, '.cinder-dot-plot__point')).toHaveLength(1);
  });
});

describe('DotPlot errors', () => {
  const estimate = (value: number, low: number, high: number) => () =>
    render(DotPlot, {
      ...base,
      series: [{ id: 'a', label: 'A', estimates: [{ category: 'After', value, low, high }] }],
    });

  test.each([
    ['low above value', 1, 2, 3],
    ['high below value', 5, 2, 3],
    ['not a number', Number.NaN, 0, 1],
  ])('names the category of an interval with %s', (_, value, low, high) => {
    expect(estimate(value, low, high)).toThrow(/rule=invalid-interval.*category="After"/);
  });

  test.each([
    ['unknown-category', [{ category: 'Missing', value: 1 }]],
    ['non-finite-value', [{ category: 'After', value: Number.POSITIVE_INFINITY }]],
    [
      'duplicate-pair',
      [
        { category: 'After', value: 1, pairId: 'p' },
        { category: 'After', value: 2, pairId: 'p' },
      ],
    ],
  ])('throws rule=%s', (rule, held) => {
    expect(() =>
      render(DotPlot, { ...base, series: [{ id: 'a', label: 'A', observations: held }] }),
    ).toThrow(`rule=${rule}`);
  });

  test('refuses repeated categories and a second estimate in one category', () => {
    expect(() => render(DotPlot, { ...base, categories: ['A', 'A'], series: [] })).toThrow(
      'rule=duplicate-category',
    );
    const twice = { category: 'After', value: 1, low: 0, high: 2 };
    expect(() =>
      render(DotPlot, { ...base, series: [{ id: 'a', label: 'A', estimates: [twice, twice] }] }),
    ).toThrow('rule=duplicate-estimate');
  });

  test('refuses limits on the category axis', () => {
    expect(() => render(DotPlot, { ...base, xAxis: { maximum: 2 } })).toThrow(
      'rule=axis-range-on-category-axis',
    );
  });
});

describe('DotPlot axis limits', () => {
  test('leaves out a dot beyond a limit, cuts its line and keeps its row', () => {
    const { container } = render(DotPlot, { ...base, yAxis: { minimum: 0, maximum: 25 } });
    // 30 and 50 are above the axis.
    expect(dots(container)).toHaveLength(2);
    expect(rows(container)).toHaveLength(4);
    expect(targets(container)).toHaveLength(2);
    const [link] = links(container);
    expect(percent(link!, 'y2')).toBeCloseTo(0, 5);
  });

  test('cuts an interval at the limit without a cap', () => {
    const { container } = render(DotPlot, {
      ...base,
      yAxis: { maximum: 8 },
      series: [
        { id: 'a', label: 'A', estimates: [{ category: 'After', value: 5, low: 2, high: 20 }] },
      ],
    });
    expect(all(container, '.cinder-dot-plot__cap')).toHaveLength(1);
    expect(percent(all(container, '.cinder-dot-plot__interval')[0]!, 'y2')).toBe(0);
  });
});

describe('DotPlot table and keyboard', () => {
  const mixed: DotPlotSeries[] = [
    {
      id: 'a',
      label: 'Sample',
      observations: [{ category: 'Before', value: 4 }],
      estimates: [{ category: 'After', value: 12, low: 10, high: 14 }],
    },
    { id: 'b', label: 'Control', observations: [{ category: 'Before', value: 6 }] },
  ];

  test('has one row per visible observation and estimate', async () => {
    const { container } = render(DotPlot, { ...base, series: mixed });
    expect(rows(container)).toEqual([
      ['Before', 'Sample', '4'],
      ['After', 'Sample', '12 (low 10, high 14)'],
      ['Before', 'Control', '6'],
    ]);
    const control = all(container, '.cinder-dot-plot__legend button')[1]!;
    await fireEvent.click(control);
    expect(rows(container)).toHaveLength(2);
    expect(dots(container)).toHaveLength(1);
  });

  test('names each target by series, category and value, with the interval ends', () => {
    const { container } = render(DotPlot, { ...base, series: mixed });
    expect(names(container)).toEqual([
      'Sample, Before, 4',
      'Control, Before, 6',
      'Sample, After, 12 (low 10, high 14)',
    ]);
  });

  test('keeps targets at the limit and replaces them with guidance past it', () => {
    const { container } = render(DotPlot, {
      ...base,
      series: mixed,
      maximumInteractivePoints: 3,
    });
    expect(targets(container)).toHaveLength(3);
    expect(container.textContent).not.toContain('Use the data table');
    cleanup();
    const past = render(DotPlot, { ...base, series: mixed, maximumInteractivePoints: 2 });
    expect(targets(past.container)).toHaveLength(0);
    expect(past.container.textContent).toContain(
      'Use the data table to inspect this chart with a keyboard.',
    );
  });

  test('moves focus with the arrow keys and shows the readout', async () => {
    const { container } = render(DotPlot, { ...base, series: mixed });
    const [first, second] = targets(container) as SVGElement[];
    await fireEvent.focus(first!);
    expect(container.querySelector('[data-cinder-active]')).not.toBeNull();
    await fireEvent.keyDown(first!, { key: 'ArrowRight' });
    expect(document.activeElement === second).toBe(true);
  });

  test('reads the dot under the pointer, not the nearest column', async () => {
    const { container } = render(DotPlot, {
      label: 'Spread',
      categories: ['Only'],
      series: [
        {
          id: 'a',
          label: 'A',
          observations: [
            ...Array.from({ length: 4 }, () => ({ category: 'Only', value: 100 })),
            { category: 'Only', value: 10 },
          ],
        },
      ],
    });
    const lone = dots(container)[4]!;
    const surface = container.querySelector('.cinder-dot-plot__hit-surface')!;
    surface.getBoundingClientRect = () => new DOMRect(0, 0, 640, 280);
    // A little past the low dot, where the columns of the tied dots lie between.
    await fireEvent.pointerMove(surface, {
      clientX: (percent(lone, 'cx') / 100) * 640 + 6,
      clientY: (percent(lone, 'cy') / 100) * 280,
    });
    expect(lone.getAttribute('data-cinder-active')).toBe('');
  });
});

describe('DotPlot states', () => {
  test.each([
    ['no series', { series: [] }],
    ['no categories', { categories: [], series: [] }],
    ['no values', { series: [{ id: 'a', label: 'A' }] }],
  ])('shows the empty state with %s', (_, props) => {
    const { container } = render(DotPlot, { ...base, ...props });
    expect(container.textContent).toContain('No chart data');
    expect(targets(container)).toHaveLength(0);
  });

  test('shows the loading state', () => {
    const { container } = render(DotPlot, { ...base, loading: true });
    expect(container.textContent).toContain('Loading chart…');
    expect(dots(container)).toHaveLength(0);
  });

  test('draws a single observation', () => {
    const { container } = render(DotPlot, {
      label: 'One',
      categories: ['Only'],
      series: [{ id: 'a', label: 'A', observations: [{ category: 'Only', value: 7 }] }],
    });
    expect(dots(container)).toHaveLength(1);
  });

  test('widens with its categories so long labels and many columns stay apart', () => {
    const { container } = render(DotPlot, base);
    expect(
      container
        .querySelector<HTMLElement>('.cinder-dot-plot__content')!
        .style.getPropertyValue('--_cinder-dot-plot-categories'),
    ).toBe('3');
  });
});
