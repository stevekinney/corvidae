/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: RingChart } = await import('./ring-chart.svelte');

afterEach(() => cleanup());

const series = [
  { id: 'a', label: 'Subscribed', value: 82 },
  { id: 'b', label: 'Active', value: 64 },
  { id: 'c', label: 'Engaged', value: 41 },
];
const css = readFileSync(new URL('./ring-chart.css', import.meta.url), 'utf8');

function radii(container: HTMLElement): number[] {
  return [...container.querySelectorAll('.cinder-ring-chart__ring')].map((node) =>
    Number(node.getAttribute('r')),
  );
}

describe('RingChart', () => {
  test('draws a track and a ring per series with radii stepping inward by thickness plus gap', () => {
    const { container } = render(RingChart, { label: 'Audience', series });
    expect(container.querySelectorAll('.cinder-ring-chart__track')).toHaveLength(3);
    const [outer, middle, inner] = radii(container) as [number, number, number];
    expect(outer).toBeGreaterThan(middle);
    expect(middle).toBeGreaterThan(inner);
    expect(outer - middle).toBe(14 + 4);
    expect(middle - inner).toBe(14 + 4);
  });

  test('computes each ring fraction against its own or the chart maximum', () => {
    const { container } = render(RingChart, {
      label: 'Audience',
      max: 200,
      series: [
        { id: 'a', label: 'A', value: 100 },
        { id: 'b', label: 'B', value: 30, max: 60 },
        { id: 'c', label: 'C', value: 500 },
        { id: 'd', label: 'D', value: 0 },
      ],
    });
    const rings = [...container.querySelectorAll<SVGCircleElement>('.cinder-ring-chart__ring')];
    expect(rings.map((ring) => ring.getAttribute('stroke-dasharray'))).toEqual([
      '0.5 1',
      '0.5 1',
      '1 1',
      '0 1',
    ]);
    expect(rings[3]!.style.display).toBe('none');
    expect(container.innerHTML).not.toContain('NaN');
  });

  test('treats negative, NaN and infinite values as zero without throwing', () => {
    const { container } = render(RingChart, {
      label: 'Audience',
      series: [
        { id: 'a', label: 'A', value: -5 },
        { id: 'b', label: 'B', value: Number.NaN },
        { id: 'c', label: 'C', value: Number.POSITIVE_INFINITY },
      ],
    });
    const rings = [...container.querySelectorAll<SVGCircleElement>('.cinder-ring-chart__ring')];
    expect(rings.map((ring) => ring.getAttribute('stroke-dasharray'))).toEqual([
      '0 1',
      '0 1',
      '0 1',
    ]);
    expect(container.innerHTML).not.toContain('NaN');
  });

  test('throws with the rule format for duplicate ids and invalid maximums', () => {
    expect(() =>
      render(RingChart, { label: 'x', series: [series[0]!, { ...series[1]!, id: 'a' }] }),
    ).toThrow('[cinder/ring-chart] rule=duplicate-series-id');
    cleanup();
    for (const max of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => render(RingChart, { label: 'x', series, max })).toThrow(
        '[cinder/ring-chart] rule=invalid-max',
      );
      cleanup();
    }
    expect(() =>
      render(RingChart, { label: 'x', series: [{ id: 'a', label: 'A', value: 1, max: 0 }] }),
    ).toThrow('[cinder/ring-chart] rule=invalid-max');
  });

  test('maps thickness and gap tokens to stroke width and radius step', () => {
    const cases = [
      ['thin', 'none', 8, 8],
      ['regular', 'sm', 14, 18],
      ['thick', 'md', 20, 28],
    ] as const;
    for (const [thickness, gap, strokeWidth, step] of cases) {
      const { container } = render(RingChart, {
        label: 'x',
        series: series.slice(0, 2),
        thickness,
        gap,
      });
      const [outer, inner] = radii(container) as [number, number];
      expect(
        container.querySelector('.cinder-ring-chart__ring')!.getAttribute('stroke-width'),
      ).toBe(String(strokeWidth));
      expect(outer - inner).toBe(step);
      cleanup();
    }
  });

  test('shrinks thickness so eight thick rings keep a positive innermost radius', () => {
    const many = Array.from({ length: 8 }, (_, index) => ({
      id: `s${index}`,
      label: `Series ${index}`,
      value: 50,
    }));
    const { container } = render(RingChart, {
      label: 'x',
      series: many,
      thickness: 'thick',
      gap: 'md',
    });
    const all = radii(container);
    expect(all.at(-1)!).toBeGreaterThan(0);
    expect(
      Number(container.querySelector('.cinder-ring-chart__ring')!.getAttribute('stroke-width')),
    ).toBeLessThan(20);
  });

  test('renders centre text only when provided and positions each alone', () => {
    const none = render(RingChart, { label: 'x', series });
    expect(none.container.querySelector('.cinder-ring-chart__value')).toBeNull();
    expect(none.container.querySelector('.cinder-ring-chart__label')).toBeNull();
    cleanup();
    const both = render(RingChart, {
      label: 'x',
      series,
      centerValue: '1,000',
      centerLabel: 'Active users',
    });
    expect(both.container.querySelector('.cinder-ring-chart__value')!.textContent).toBe('1,000');
    expect(both.container.querySelector('.cinder-ring-chart__value')!.getAttribute('y')).toBe('96');
    expect(both.container.querySelector('.cinder-ring-chart__label')!.getAttribute('y')).toBe(
      '116',
    );
    cleanup();
    const valueOnly = render(RingChart, { label: 'x', series, centerValue: '72%' });
    expect(valueOnly.container.querySelector('.cinder-ring-chart__value')!.getAttribute('y')).toBe(
      '108',
    );
    cleanup();
    const labelOnly = render(RingChart, { label: 'x', series, centerLabel: 'Used' });
    expect(labelOnly.container.querySelector('.cinder-ring-chart__label')!.getAttribute('y')).toBe(
      '108',
    );
  });

  test('colours rings inline by index, lets color and theme.palette win, and sets no stylesheet stroke', () => {
    const { container } = render(RingChart, {
      label: 'x',
      series: [series[0]!, series[1]!, { ...series[2]!, color: 'rebeccapurple' }],
    });
    const strokes = [
      ...container.querySelectorAll<SVGCircleElement>('.cinder-ring-chart__ring'),
    ].map((ring) => ring.style.getPropertyValue('stroke'));
    expect(strokes).toEqual([
      'var(--cinder-chart-series-1)',
      'var(--cinder-chart-series-2)',
      'rebeccapurple',
    ]);
    expect(css).not.toMatch(/\.cinder-ring-chart__ring\s*\{[^}]*\bstroke:/);
    cleanup();
    const themed = render(RingChart, { label: 'x', series, theme: { palette: ['red', 'green'] } });
    expect(
      [...themed.container.querySelectorAll<SVGCircleElement>('.cinder-ring-chart__ring')].map(
        (ring) => ring.style.getPropertyValue('stroke'),
      ),
    ).toEqual(['red', 'green', 'red']);
  });

  test('shows a legend in series order with formatted values and honours legendPosition', () => {
    const { container } = render(RingChart, {
      label: 'x',
      series,
      valueFormatter: (value) => `${value} pts`,
    });
    const items = [...container.querySelectorAll('.cinder-ring-chart__legend li')].map((item) =>
      item.textContent?.replace(/\s+/g, ' ').trim(),
    );
    // Each value reads against its maximum, so a bare "82" is never left without its scale.
    expect(items).toEqual([
      'Subscribed 82 pts of 100 pts',
      'Active 64 pts of 100 pts',
      'Engaged 41 pts of 100 pts',
    ]);
    expect(container.querySelector('table')!.textContent).toContain('82 pts');
    cleanup();
    expect(
      render(RingChart, { label: 'x', series, legendPosition: 'none' }).container.querySelector(
        '.cinder-ring-chart__legend',
      ),
    ).toBeNull();
    cleanup();
    expect(
      render(RingChart, { label: 'x', series, legendPosition: 'end' }).container.querySelector(
        '.cinder-ring-chart__body--legend-end',
      ),
    ).not.toBeNull();
  });

  test('keeps the description above the graphic and legend when the legend is at the end', () => {
    const { container } = render(RingChart, {
      label: 'x',
      description: 'Weekly activity',
      series,
      legendPosition: 'end',
    });
    const figure = container.querySelector('figure')!;
    const body = container.querySelector('.cinder-ring-chart__body--legend-end')!;
    expect(body.parentElement).toBe(figure);
    expect(body.querySelector('svg')).not.toBeNull();
    expect(body.querySelector('.cinder-ring-chart__legend')).not.toBeNull();
    expect(body.querySelector('.cinder-ring-chart__description')).toBeNull();
    expect(figure.firstElementChild!.className).toContain('cinder-ring-chart__description');
  });

  test('hides the legend from assistive technology only while the data table is present', () => {
    const legendOf = (props: Record<string, unknown>) => {
      const { container } = render(RingChart, { label: 'x', series, ...props });
      const legend = container.querySelector('.cinder-ring-chart__legend')!;
      const hidden = legend.getAttribute('aria-hidden');
      cleanup();
      return hidden;
    };
    expect(legendOf({})).toBe('true');
    expect(legendOf({ dataTableVisibility: 'visible' })).toBe('true');
    expect(legendOf({ dataTableVisibility: 'hidden' })).toBeNull();
  });

  test('names the image, describes it with a summary of every ring, and provides a data table', () => {
    const { container } = render(RingChart, {
      label: 'Audience',
      description: 'How people engage',
      series,
    });
    const svg = container.querySelector('svg')!;
    expect(svg.getAttribute('role')).toBe('img');
    expect(svg.getAttribute('aria-label')).toBe('Audience');
    const ids = container.querySelector('figure')!.getAttribute('aria-describedby')!.split(' ');
    const text = ids
      .map((id) => container.querySelector(`#${CSS.escape(id)}`)!.textContent)
      .join(' ');
    expect(text).toContain('How people engage');
    expect(text).toContain('Subscribed: 82 of 100 (82%)');
    expect(text).toContain('Engaged: 41 of 100 (41%)');
    const table = container.querySelector('table')!;
    expect(table.querySelector('caption')!.textContent).toBe('Audience');
    expect([...table.querySelectorAll('thead th')].map((cell) => cell.textContent?.trim())).toEqual(
      ['Series', 'Value', 'Maximum', 'Percent'],
    );
    expect(table.querySelectorAll('tbody tr')).toHaveLength(3);
    expect(table.closest('.cinder-sr-only')).not.toBeNull();
    expect(table.className).not.toContain('cinder-sr-only');
  });

  test('reports the true value in the summary and table when a ring is full', () => {
    const { container } = render(RingChart, {
      label: 'x',
      series: [{ id: 'a', label: 'A', value: 150 }],
    });
    expect(container.querySelector('.cinder-sr-only')!.textContent).toContain(
      'A: 150 of 100 (150%)',
    );
  });

  test('controls data table visibility', () => {
    expect(
      render(RingChart, {
        label: 'x',
        series,
        dataTableVisibility: 'hidden',
      }).container.querySelector('table'),
    ).toBeNull();
    cleanup();
    expect(
      render(RingChart, {
        label: 'x',
        series,
        dataTableVisibility: 'visible',
      }).container.querySelector('table')!.className,
    ).not.toContain('cinder-sr-only');
  });

  test('applies size modifier classes with matching css sizes and forwards rest props and class', () => {
    for (const [size, rem] of [
      ['sm', '8rem'],
      ['md', '12rem'],
      ['lg', '16rem'],
    ] as const) {
      const { container } = render(RingChart, {
        label: 'x',
        series,
        size,
        class: 'custom',
        'data-testid': 'root',
      });
      const root = container.querySelector('[data-testid="root"]')!;
      expect(root.classList.contains(`cinder-ring-chart--${size}`)).toBe(true);
      expect(root.classList.contains('custom')).toBe(true);
      expect(css).toContain(`inline-size: ${rem}`);
      cleanup();
    }
  });

  test('renders an empty series array as an empty svg and a table without rows', () => {
    const { container } = render(RingChart, { label: 'x', series: [] });
    expect(container.querySelectorAll('.cinder-ring-chart__ring')).toHaveLength(0);
    expect(container.querySelector('.cinder-ring-chart__legend')).toBeNull();
    expect(container.querySelectorAll('tbody tr')).toHaveLength(0);
  });
});

describe('RingChart legend', () => {
  test('a legend value never wraps across lines and the label is the part that shrinks', () => {
    const value = css.match(/\.cinder-ring-chart__legend-value \{[^}]*\}/)?.[0] ?? '';
    expect(value).toContain('white-space: nowrap');
    const label = css.match(/\.cinder-ring-chart__legend-label \{[^}]*\}/)?.[0] ?? '';
    expect(label).toContain('min-inline-size: 0');
  });
});

describe('RingChart legend beside the graphic', () => {
  test('wraps beneath the ring when the pair does not fit, with no fixed container threshold', () => {
    const body = css.match(/\.cinder-ring-chart__body--legend-end \{[^}]*\}/)?.[0] ?? '';
    expect(body).toContain('flex-wrap: wrap');
    expect(body).toContain('max-inline-size: 100%');
    expect(css).not.toMatch(/@container \(inline-size < 22rem\)/);
  });
});
