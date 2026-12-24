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
const { default: LineChart } = await import('./line-chart.svelte');
const { default: AreaChart } = await import('../area-chart/area-chart.svelte');

afterEach(() => cleanup());

const series = [
  {
    id: 'spend',
    label: 'Spend',
    data: [
      { x: 'Jan', y: 20 },
      { x: 'Feb', y: 45 },
      { x: 'Mar', y: 90 },
    ],
  },
  {
    id: 'budget',
    label: 'Budget',
    data: [
      { x: 'Jan', y: 30 },
      { x: 'Feb', y: 40 },
      { x: 'Mar', y: 50 },
    ],
  },
];

const numericSeries = [
  {
    id: 'speed',
    label: 'Speed',
    data: [0, 1, 2, 3, 4].map((x) => ({ x, y: x * 10 })),
  },
];

for (const [name, Chart] of [
  ['LineChart', LineChart],
  ['AreaChart', AreaChart],
] as const) {
  describe(`${name} repeated text`, () => {
    test('renders when a format gives several x ticks one label', () => {
      const years = [
        {
          id: 'spend',
          label: 'Spend',
          data: [2024, 2025].map((x) => ({ x, y: x - 2000 })),
        },
      ];
      const { container } = render(Chart, {
        label: 'Years',
        series: years,
        xAxis: {
          minimum: 2024,
          maximum: 2025,
          format: (value) => Number(value).toFixed(0),
        },
      });

      const labels = [...container.querySelectorAll(`text[text-anchor]`)].map(
        (text) => text.textContent,
      );
      expect(labels.filter((label) => label === '2024').length).toBeGreaterThan(1);
    });

    test('renders when every formatted label and caller label is the same', () => {
      const same = ['first', 'second'].map((id) => ({
        id,
        label: 'Same',
        data: [1, 2, 3].map((x) => ({ x, y: x })),
      }));
      const { container } = render(Chart, {
        label: 'Repeated',
        series: same,
        xAxis: { format: () => 'x' },
        yAxis: { format: () => 'y' },
        referenceLines: [
          { axis: 'y', value: 2, label: 'Same', lineStyle: 'solid' },
          { axis: 'y', value: 2, label: 'Same', lineStyle: 'solid' },
        ],
        markers: [
          { seriesId: 'first', x: 2, label: 'Same' },
          { seriesId: 'first', x: 2, label: 'Same' },
        ],
        ...(name === 'LineChart' ? { endLabelsVisible: true } : {}),
      });

      expect(container.querySelectorAll('.cinder-chart-annotations__reference-line')).toHaveLength(
        2,
      );
    });
  });
}

/** Each annotation label's box, at the 7px a character the chart assumes before it can measure. */
const labelBoxes = (container: HTMLElement) =>
  [...container.querySelectorAll('.cinder-chart-annotations__label')].map((label) => {
    const width = (label.textContent ?? '').length * 7;
    const anchor = label.getAttribute('text-anchor');
    const x = Number(label.getAttribute('x'));
    const left = anchor === 'start' ? x : anchor === 'end' ? x - width : x - width / 2;
    const top = Number(label.getAttribute('y')) - 12;
    return { left, right: left + width, top, bottom: top + 16 };
  });

for (const [name, Chart] of [
  ['LineChart', LineChart],
  ['AreaChart', AreaChart],
] as const) {
  describe(`${name} legibility`, () => {
    test('moves annotation labels apart so that none covers another', () => {
      const { container } = render(Chart, {
        label: 'Speed',
        series: numericSeries,
        referenceLines: [
          { axis: 'y', value: 40, label: 'Approved monthly ceiling', lineStyle: 'dashed' },
          { axis: 'x', value: 4, label: 'Migration shipped', lineStyle: 'solid' },
        ],
        markers: [
          { seriesId: 'speed', x: 4, label: 'Peak of the month' },
          { seriesId: 'speed', x: 4, label: 'Peak of the quarter' },
        ],
      });

      const boxes = labelBoxes(container);
      expect(boxes).toHaveLength(4);
      for (const [index, box] of boxes.entries()) {
        for (const other of boxes.slice(index + 1)) {
          const apart =
            box.right <= other.left ||
            other.right <= box.left ||
            box.bottom <= other.top ||
            other.bottom <= box.top;
          expect(apart).toBe(true);
        }
      }
    });

    test('keeps a long marker label inside the plot, clear of the y ticks', () => {
      const { container } = render(Chart, {
        label: 'Speed',
        series: numericSeries,
        markers: [{ seriesId: 'speed', x: 1, label: 'Compute passes object storage' }],
      });

      const [box] = labelBoxes(container);
      expect(box!.left).toBeGreaterThanOrEqual(0);
    });

    test('thins x labels that would print over each other', () => {
      const months = Array.from({ length: 8 }, (_, index) => `The month numbered ${index + 1}`);
      const { container } = render(Chart, {
        label: 'Months',
        series: [{ id: 'spend', label: 'Spend', data: months.map((x) => ({ x, y: 1 })) }],
        dataTableVisibility: 'hidden',
      });

      const shown = [...container.querySelectorAll('[class$="__tick-label"]')]
        .map((text) => text.textContent ?? '')
        .filter((label) => label.startsWith('The month'));
      expect(shown.length).toBeGreaterThan(0);
      expect(shown.length).toBeLessThan(months.length);
      expect(shown[0]).toBe(months[0]);
    });

    test('labels the exact limits a caller sets, in place of a round tick beside one', () => {
      const { container } = render(Chart, {
        label: 'Speed',
        series: numericSeries,
        yAxis: { minimum: 9, maximum: 33 },
      });

      const ticks = [...container.querySelectorAll('[class$="__tick-label"][x="-8"]')].map(
        (text) => text.textContent,
      );
      // 10 sits beside the limit at 9 and gives way; 30 stands clear of the limit at 33.
      expect(ticks).toEqual(['9', '15', '20', '25', '30', '33']);
    });

    test('puts a marker label before its point where the line rises after it', () => {
      const { container } = render(Chart, {
        label: 'Speed',
        series: numericSeries,
        markers: [{ seriesId: 'speed', x: 2, label: 'Turn' }],
      });

      const label = container.querySelector('.cinder-chart-annotations__label')!;
      const point = container
        .querySelector('.cinder-chart-annotations__marker')!
        .getAttribute('d')!;
      expect(label.getAttribute('text-anchor')).toBe('end');
      expect(Number(label.getAttribute('x'))).toBeLessThan(Number(point.slice(1).split(',')[0]));
    });
  });
}

const tableText = (container: HTMLElement) =>
  [...container.querySelectorAll('tbody tr')].map((row) =>
    [...row.children].map((cell) => cell.textContent?.trim()),
  );

const lines = (container: HTMLElement) => [
  ...container.querySelectorAll('.cinder-chart-annotations__reference-line'),
];

const labels = (container: HTMLElement) =>
  [...container.querySelectorAll('.cinder-chart-annotations__label')].map(
    (label) => label.textContent,
  );

function warnings(run: () => void): string[] {
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    run();
    return warn.mock.calls.map((call) => String(call[0]));
  } finally {
    warn.mockRestore();
  }
}

for (const [name, Chart] of [
  ['LineChart', LineChart],
  ['AreaChart', AreaChart],
] as const) {
  describe(`${name} reference lines and markers`, () => {
    test('draws a line on each axis and names both in the table', () => {
      const { container } = render(Chart, {
        label: 'Spending',
        series,
        referenceLines: [
          { axis: 'y', value: 60, label: 'Ceiling', lineStyle: 'dashed' },
          { axis: 'x', value: 'Feb', label: 'Price change', lineStyle: 'solid' },
        ],
      });

      const [ceiling, change] = lines(container);
      expect(ceiling?.getAttribute('y1')).toBe(ceiling?.getAttribute('y2') ?? '');
      expect(ceiling?.getAttribute('stroke-dasharray')).toBe('10 4');
      expect(change?.getAttribute('x1')).toBe(change?.getAttribute('x2') ?? '');
      expect(change?.hasAttribute('stroke-dasharray')).toBe(false);
      expect(labels(container)).toEqual(['Ceiling', 'Price change']);
      expect(tableText(container).slice(-2)).toEqual([
        ['Reference line: Ceiling', '', '60'],
        ['Reference line: Price change', 'Feb', ''],
      ]);
    });

    test('draws a diamond at a marker and lists it with its value', () => {
      const { container } = render(Chart, {
        label: 'Spending',
        series,
        markers: [{ seriesId: 'spend', x: 'Mar', label: 'Crossover' }],
      });

      expect(container.querySelectorAll('.cinder-chart-annotations__marker')).toHaveLength(1);
      expect(labels(container)).toEqual(['Crossover']);
      expect(tableText(container).at(-1)).toEqual(['Marker: Crossover (Spend)', 'Mar', '90']);
    });

    test('skips a marker whose series or x is not in the data, and warns for each', () => {
      let container!: HTMLElement;
      const messages = warnings(() => {
        container = render(Chart, {
          label: 'Spending',
          series,
          markers: [
            { seriesId: 'nobody', x: 'Mar', label: 'Unknown series' },
            { seriesId: 'spend', x: 'Dec', label: 'Unknown x' },
          ],
        }).container;
      });

      expect(container.querySelector('.cinder-chart-annotations__marker')).toBeNull();
      expect(messages).toHaveLength(2);
      expect(messages[0]).toContain('there is no series "nobody"');
      expect(messages[1]).toContain('series "spend" has no value at its x');
    });

    test('widens an automatic value range to hold a line above the data', () => {
      const { container } = render(Chart, {
        label: 'Spending',
        series,
        referenceLines: [{ axis: 'y', value: 200, label: 'Ceiling', lineStyle: 'dashed' }],
      });

      const ticks = [...container.querySelectorAll('text')].map((text) => text.textContent);
      expect(ticks).toContain('200');
      expect(Number(lines(container)[0]?.getAttribute('y1'))).toBeGreaterThanOrEqual(0);
    });

    test('a set limit wins over a line outside it, which is not drawn and warns', () => {
      let container!: HTMLElement;
      const messages = warnings(() => {
        container = render(Chart, {
          label: 'Spending',
          series,
          yAxis: { maximum: 100 },
          referenceLines: [{ axis: 'y', value: 200, label: 'Ceiling', lineStyle: 'dashed' }],
        }).container;
      });

      expect(lines(container)).toHaveLength(0);
      expect(messages[0]).toContain('outside the y axis range');
      expect(tableText(container).at(-1)).toEqual(['Reference line: Ceiling', '', '200']);
    });

    test('matches an ISO string from JSON to a date x', () => {
      const dated = [
        {
          id: 'spend',
          label: 'Spend',
          data: [1, 2, 3].map((day) => ({ x: new Date(Date.UTC(2026, 0, day)), y: day })),
        },
      ];
      const annotations = JSON.parse(
        JSON.stringify({
          referenceLines: [
            { axis: 'x', value: new Date(Date.UTC(2026, 0, 2)), label: 'Ship', lineStyle: 'solid' },
          ],
          markers: [{ seriesId: 'spend', x: new Date(Date.UTC(2026, 0, 3)), label: 'Peak' }],
        }),
      );
      const { container } = render(Chart, { label: 'Spending', series: dated, ...annotations });

      expect(lines(container)).toHaveLength(1);
      expect(container.querySelectorAll('.cinder-chart-annotations__marker')).toHaveLength(1);
    });
  });

  describe(`${name} axis ranges`, () => {
    test('uses the limits exactly and clips the marks to the plot', () => {
      const { container } = render(Chart, {
        label: 'Speed',
        series: numericSeries,
        yAxis: { minimum: 3, maximum: 33 },
      });

      // Value-axis labels sit left of the plot.
      const ticks = [...container.querySelectorAll('text[x="-8"]')].map((text) => text.textContent);
      expect(ticks).not.toContain('0');
      expect(ticks).not.toContain('40');
      const clip = container.querySelector('clipPath');
      expect(clip).not.toBeNull();
      expect(container.querySelector('[class$="__line"]')?.getAttribute('clip-path')).toBe(
        `url(#${clip?.id})`,
      );
    });

    test('puts a value at the maximum on the top edge and one at the minimum on the bottom', () => {
      const { container } = render(Chart, {
        label: 'Speed',
        series: numericSeries,
        yAxis: { minimum: 10, maximum: 33 },
        xAxis: { maximum: 3 },
      });
      const height = Number(container.querySelector('clipPath rect')?.getAttribute('height')) - 4;
      const target = (name: string) =>
        container.querySelector(`[role="img"][aria-label="${name}"]`)?.getAttribute('cy');

      expect(Number(target('Speed, 1, 10'))).toBeCloseTo(height);
      expect(Number(target('Speed, 3, 30'))).toBeCloseTo((height * 3) / 23);
    });

    test('drops focus targets outside the plot and keeps their rows', () => {
      const { container } = render(Chart, {
        label: 'Speed',
        series: numericSeries,
        xAxis: { minimum: 1, maximum: 3 },
      });

      const names = [...container.querySelectorAll('[role="img"][tabindex="0"]')].map((target) =>
        target.getAttribute('aria-label'),
      );
      expect(names).toEqual(['Speed, 1, 10', 'Speed, 2, 20', 'Speed, 3, 30']);
      expect(tableText(container)).toHaveLength(5);
      expect(container.querySelector('table caption')?.textContent).toBe('Speed');
    });

    test('keeps the table and no empty state when every point is outside', () => {
      const { container, queryByText } = render(Chart, {
        label: 'Speed',
        series: numericSeries,
        yAxis: { minimum: 500 },
      });

      expect(queryByText('No chart data')).toBeNull();
      expect(container.querySelector('[role="img"][tabindex="0"]')).toBeNull();
      expect(tableText(container)).toHaveLength(5);
    });

    test.each([
      [{ xAxis: { minimum: Number.NaN } }, 'axis=xAxis'],
      [{ yAxis: { maximum: Number.POSITIVE_INFINITY } }, 'axis=yAxis'],
      [{ yAxis: { minimum: 5, maximum: 5 } }, 'axis=yAxis'],
      [{ xAxis: { minimum: 3, maximum: 1 } }, 'axis=xAxis'],
    ])('rejects %o', (props, axis) => {
      expect(() => render(Chart, { label: 'Speed', series: numericSeries, ...props })).toThrow(
        axis,
      );
    });

    test('rejects a range on a category or date x axis', () => {
      expect(() => render(Chart, { label: 'Spending', series, xAxis: { minimum: 1 } })).toThrow(
        'rule=axis-range-on-category-axis axis=xAxis',
      );
      expect(() =>
        render(Chart, {
          label: 'Spending',
          series: [{ id: 'a', label: 'A', data: [{ x: new Date(0), y: 1 }] }],
          xAxis: { maximum: 1 },
        }),
      ).toThrow('rule=axis-range-on-date-axis axis=xAxis');
    });
  });

  describe(`${name} series line styles`, () => {
    test("a series' own lineStyle wins over the automatic pattern", () => {
      const { container } = render(Chart, {
        label: 'Spending',
        series: [
          { ...series[0]!, lineStyle: 'dotted' as const },
          { ...series[1]!, lineStyle: 'solid' as const },
          { ...series[1]!, id: 'third', label: 'Third', lineStyle: 'dashed' as const },
        ],
      });

      const dashes = [...container.querySelectorAll('[class$="__line"]')].map((path) =>
        path.getAttribute('stroke-dasharray'),
      );
      expect(dashes).toEqual(['2 4', null, '7 4']);
    });
  });
}

describe('LineChart end labels', () => {
  const tied = ['Alpha', 'Beta', 'Gamma'].map((label, index) => ({
    id: label,
    label,
    data: [
      { x: 'Jan', y: index * 20 },
      { x: 'Feb', y: 50 },
    ],
  }));

  test('labels each line and moves the ones that collide, each with a solid leader line', () => {
    const { container } = render(LineChart, {
      label: 'Trends',
      series: tied,
      endLabelsVisible: true,
    });

    const texts = [...container.querySelectorAll('.cinder-chart-end-labels__label')];
    expect(texts.map((text) => text.textContent)).toEqual(['Alpha', 'Beta', 'Gamma']);
    const centres = texts.map((text) => Number(text.getAttribute('y')));
    expect(centres[1]! - centres[0]!).toBeGreaterThanOrEqual(16);
    expect(centres[2]! - centres[1]!).toBeGreaterThanOrEqual(16);
    const leaders = [...container.querySelectorAll('.cinder-chart-end-labels__leader')];
    expect(leaders.map((leader) => leader.getAttribute('stroke-dasharray'))).toEqual([
      null,
      null,
      null,
    ]);
  });

  test('shows the legend when a label is shortened, even with legendPosition none', () => {
    const long = tied.map((item) => ({ ...item, label: `${item.label} ${'x'.repeat(120)}` }));
    const props = { label: 'Trends', legendPosition: 'none' as const, endLabelsVisible: true };
    const { container } = render(LineChart, { ...props, series: long });

    expect(container.querySelector('[aria-label="Series"]')?.textContent).toContain(long[0]!.label);
    cleanup();

    const short = render(LineChart, { ...props, series: tied });
    expect(short.container.querySelector('[aria-label="Series"]')).toBeNull();
  });

  test('draws none by default and skips a hidden series', () => {
    const plain = render(LineChart, { label: 'Trends', series: tied });
    expect(plain.container.querySelector('.cinder-chart-end-labels')).toBeNull();
    cleanup();

    const hidden = render(LineChart, {
      label: 'Trends',
      series: tied,
      endLabelsVisible: true,
      hiddenSeriesIds: ['Beta'],
    });
    expect(hidden.container.querySelectorAll('.cinder-chart-end-labels__label')).toHaveLength(2);
  });
});

describe('LineChart end labels on a line the axis range cuts off', () => {
  const line = (id: string, points: [number, number | null][]) => ({
    id,
    label: id,
    data: points.map(([x, y]) => ({ x, y })),
  });

  const draw = (series: ReturnType<typeof line>[], range: Record<string, unknown> = {}) => {
    const { container } = render(LineChart, {
      label: 'Cut off',
      series,
      endLabelsVisible: true,
      legendPosition: 'none',
      ...range,
    });
    const clip = container.querySelector('clipPath rect');
    return {
      container,
      /** The plot's size; the clip reaches 2px past each side. */
      width: Number(clip?.getAttribute('width')) - 4,
      height: Number(clip?.getAttribute('height')) - 4,
      /** Where each leader line starts: the point its label is anchored to. */
      anchors: [...container.querySelectorAll('.cinder-chart-end-labels__leader')].map((leader) => {
        const [x, y] = leader.getAttribute('d')!.slice(1).split('L')[0]!.split(',').map(Number);
        return { x: x!, y: y! };
      }),
      /** The vertices of the drawn line. */
      vertices: [
        ...(container.querySelector('.cinder-line-chart__line')?.getAttribute('d') ?? '').matchAll(
          /[ML](-?[\d.]+),(-?[\d.]+)/g,
        ),
      ].map((match) => ({
        x: Number(match[1]),
        y: Number(match[2]),
      })),
    };
  };

  type Point = { x: number; y: number };
  const yAt = (from: Point, to: Point, x: number) =>
    from.y + ((to.y - from.y) * (x - from.x)) / (to.x - from.x);
  const xAt = (from: Point, to: Point, y: number) =>
    from.x + ((to.x - from.x) * (y - from.y)) / (to.y - from.y);

  test('labels a line that crosses the plot with every point outside it', () => {
    const { container, anchors, vertices, width } = draw(
      [
        line('across', [
          [0, 20],
          [100, 80],
        ]),
      ],
      { xAxis: { minimum: 25, maximum: 75 } },
    );

    expect(container.querySelector('.cinder-chart-end-labels__label')?.textContent).toBe('across');
    expect(anchors[0]!.x).toBeCloseTo(width, 1);
    expect(anchors[0]!.y).toBeCloseTo(yAt(vertices[0]!, vertices[1]!, width), 1);
  });

  test('labels a line that runs past the x maximum where it leaves the plot', () => {
    const { anchors, vertices, width } = draw(
      [
        line('past', [
          [0, 10],
          [1, 20],
          [2, 40],
        ]),
      ],
      { xAxis: { maximum: 1.5 } },
    );

    expect(anchors[0]!.x).toBeCloseTo(width, 1);
    expect(anchors[0]!.y).toBeCloseTo(yAt(vertices[1]!, vertices[2]!, width), 1);
  });

  for (const [side, value, range] of [
    ['top', 90, { maximum: 50 }],
    ['bottom', 0, { minimum: 30 }],
  ] as const) {
    test(`labels a line that leaves through the ${side} at the crossing`, () => {
      const { anchors, vertices, height } = draw(
        [
          line('leaves', [
            [0, 40],
            [1, 45],
            [2, value],
          ]),
        ],
        { yAxis: range },
      );
      const edge = side === 'top' ? 0 : height;

      expect(anchors[0]!.y).toBeCloseTo(edge, 1);
      expect(anchors[0]!.x).toBeCloseTo(xAt(vertices[1]!, vertices[2]!, edge), 1);
    });
  }

  test('labels the last point of a line that leaves and comes back', () => {
    const { anchors, vertices } = draw(
      [
        line('returns', [
          [0, 10],
          [1, 90],
          [2, 20],
        ]),
      ],
      { yAxis: { maximum: 50 } },
    );

    expect(anchors[0]).toEqual(vertices[2]);
  });

  test('labels the last crossing of a line that leaves, comes back and leaves again', () => {
    const { anchors, vertices } = draw(
      [
        line('again', [
          [0, 10],
          [1, 90],
          [2, 20],
          [3, 90],
        ]),
      ],
      { yAxis: { maximum: 50 } },
    );

    expect(anchors[0]!.x).toBeCloseTo(xAt(vertices[2]!, vertices[3]!, 0), 1);
  });

  test('floats no label at the edge across a gap', () => {
    const { anchors, vertices } = draw(
      [
        line('gap', [
          [0, 10],
          [1, 20],
          [2, null],
          [3, 40],
        ]),
      ],
      { xAxis: { maximum: 2.5 } },
    );

    expect(anchors[0]).toEqual(vertices[1]);
  });

  test('gives no label to a line wholly outside the plot', () => {
    const { anchors } = draw(
      [
        line('outside', [
          [0, 80],
          [1, 90],
        ]),
      ],
      { yAxis: { minimum: 0, maximum: 50 } },
    );

    expect(anchors).toEqual([]);
  });

  test('labels a single point inside the plot and not one outside it', () => {
    const { anchors, container } = draw([line('in', [[1, 20]]), line('out', [[1, 80]])], {
      yAxis: { minimum: 0, maximum: 50 },
    });

    expect(anchors).toHaveLength(1);
    expect(container.querySelector('.cinder-chart-end-labels__label')?.textContent).toBe('in');
  });

  test('moves apart the labels of lines that leave at one place', () => {
    const points: [number, number][] = [
      [0, 10],
      [2, 30],
    ];
    const { container } = draw(
      ['one', 'two', 'three'].map((id) => line(id, points)),
      { xAxis: { maximum: 1 } },
    );

    const centres = [...container.querySelectorAll('.cinder-chart-end-labels__label')].map((text) =>
      Number(text.getAttribute('y')),
    );
    expect(centres).toHaveLength(3);
    expect(centres[1]! - centres[0]!).toBeGreaterThanOrEqual(16);
    expect(centres[2]! - centres[1]!).toBeGreaterThanOrEqual(16);
  });

  test('anchors at the final point when no axis range cuts the line', () => {
    const { container, anchors } = draw([
      line('whole', [
        [0, 10],
        [1, 30],
        [2, 20],
      ]),
    ]);

    const last = [...container.querySelectorAll('.cinder-line-chart__point')].at(-1)!;
    expect(anchors[0]).toEqual({
      x: Number(last.getAttribute('cx')),
      y: Number(last.getAttribute('cy')),
    });
  });
});
