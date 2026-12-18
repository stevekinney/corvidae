/// <reference lib="dom" />
import { afterAll, afterEach, describe, expect, test } from 'bun:test';

import {
  DEFAULT_TEST_VIEWPORT,
  setTestViewportWidth,
} from '@lostgradient/component-tooling/test/viewport.ts';
import { setupHappyDom } from '@lostgradient/testing';
import type {
  ChartMarkContext,
  ChartXAxisConfiguration,
  ChartXValue,
} from '../../../../core/src/index.ts';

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
const { createRawSnippet } = await import('svelte');
const { default: AreaChart } =
  await import('@lostgradient/chart/components/area-chart/area-chart.svelte');

afterEach(() => cleanup());

const series = [
  {
    id: 'usage',
    label: 'Usage',
    data: [
      { x: 'Jan', y: 30 },
      { x: 'Feb', y: 45 },
    ],
  },
  {
    id: 'storage',
    label: 'Storage',
    data: [
      { x: 'Jan', y: 15 },
      { x: 'Feb', y: 24 },
    ],
  },
];

describe('AreaChart', () => {
  test('renders area geometry and a screen-reader table by default', () => {
    const { container } = render(AreaChart, { label: 'Usage trend', series });

    expect(container.querySelector('.cinder-area-chart__area')).not.toBeNull();
    // The wrapper clips the table: sr-only on a display:table box alone widened the page.
    expect(container.querySelector('table')?.className).not.toContain('cinder-sr-only');
    expect(container.querySelector('.cinder-sr-only table')).not.toBeNull();
  });

  test('a hidden data table leaves no tab stop and no scroll box', () => {
    const { container } = render(AreaChart, { label: 'Usage trend', series });

    expect(container.querySelector('.cinder-sr-only [tabindex]')).toBeNull();
    expect(container.querySelector('.cinder-sr-only .cinder-table-scroll')).toBeNull();
  });

  test('stacked mode marks the chart mode', () => {
    const xAxis: ChartXAxisConfiguration = { tickLabelRotation: -30 };
    const { container } = render(AreaChart, {
      label: 'Usage trend',
      mode: 'stacked',
      series,
      xAxis,
    });
    expect(container.querySelector('[data-cinder-mode="stacked"]')).not.toBeNull();
  });

  test('exposes the resolved lower stack baseline to custom marks', () => {
    const mark = createRawSnippet<[ChartMarkContext]>((getContext) => ({
      render: () => {
        const context = getContext();
        const point = context.points[0];
        return `<g data-custom-area="${context.series.id}" data-pixel-y="${point?.pixelY}" data-pixel-y0="${point?.pixelY0}"></g>`;
      },
    }));
    const { container } = render(AreaChart, {
      label: 'Stacked custom areas',
      mode: 'stacked',
      mark,
      series,
    });
    const lowerSeries = container.querySelector('[data-custom-area="usage"]');
    const upperSeries = container.querySelector('[data-custom-area="storage"]');
    const lowerSeriesUpperCoordinate = Number(lowerSeries?.getAttribute('data-pixel-y'));
    const upperSeriesBaseline = Number(upperSeries?.getAttribute('data-pixel-y0'));

    expect(Number.isFinite(upperSeriesBaseline)).toBe(true);
    expect(upperSeriesBaseline).toBeCloseTo(lowerSeriesUpperCoordinate);
  });

  test('scopes gradient resource ids to the existing chart id', () => {
    const first = render(AreaChart, { id: 'usage-primary', label: 'Primary usage', series });
    const second = render(AreaChart, { id: 'usage-comparison', label: 'Comparison usage', series });
    const firstGradient = first.container.querySelector('linearGradient');
    const secondGradient = second.container.querySelector('linearGradient');

    expect(firstGradient?.id).toBe('usage_dprimary-gradient-usage');
    expect(secondGradient?.id).toBe('usage_dcomparison-gradient-usage');
    expect(firstGradient?.id).not.toBe(secondGradient?.id);
    expect(first.container.querySelector('.cinder-area-chart__area')?.getAttribute('fill')).toBe(
      'url(#usage_dprimary-gradient-usage)',
    );
  });

  test('fills each area with a tint of its line colour that keeps its hue to the baseline', () => {
    // The old 0.42 to 0.08 ramp left the lower area near-grey (OKLCH chroma under 0.03); 0.35 at
    // the baseline keeps every default series at chroma 0.045 or more in both themes.
    const { container } = render(AreaChart, { label: 'Usage trend', series });
    const stops = [...container.querySelectorAll('linearGradient')[0]!.querySelectorAll('stop')];
    const stroke = container
      .querySelector('.cinder-area-chart__line[data-cinder-series="usage"]')
      ?.getAttribute('stroke');

    expect(stroke).toBe('var(--cinder-chart-series-1)');
    expect(stops.map((stop) => stop.getAttribute('stop-opacity'))).toEqual(['0.55', '0.35']);
    expect(stops.map((stop) => stop.getAttribute('stop-color'))).toEqual([
      'var(--cinder-chart-series-1)',
      'var(--cinder-chart-series-1)',
    ]);
  });

  test('paints every fill before any line so a later fill never covers an earlier line', () => {
    const { container } = render(AreaChart, { label: 'Usage trend', series });
    const marks = [
      ...container.querySelectorAll('.cinder-area-chart__area, .cinder-area-chart__line'),
    ].map((path) => `${path.getAttribute('class')}:${path.getAttribute('data-cinder-series')}`);

    expect(marks).toEqual([
      'cinder-area-chart__area:usage',
      'cinder-area-chart__area:storage',
      'cinder-area-chart__line:usage',
      'cinder-area-chart__line:storage',
    ]);
  });

  test('escapes functional-IRI characters in explicit chart ids', () => {
    const { container } = render(AreaChart, { id: 'usage)', label: 'Unsafe id usage', series });
    const gradient = container.querySelector('linearGradient');
    const area = container.querySelector('.cinder-area-chart__area');

    expect(gradient?.id).toBe('usage_x29-gradient-usage');
    expect(area?.getAttribute('fill')).toBe('url(#usage_x29-gradient-usage)');
  });

  test('stacked mode draws upper series from cumulative offsets', () => {
    const { container } = render(AreaChart, { label: 'Usage trend', mode: 'stacked', series });
    const paths = [...container.querySelectorAll('.cinder-area-chart__area')].map((path) =>
      path.getAttribute('d'),
    );

    expect(paths[0]).not.toBe(paths[1]);
    expect(paths[1]).toContain('Z');
  });

  test('stacked mode rejects negative values', () => {
    expect(() =>
      render(AreaChart, {
        label: 'Bad chart',
        mode: 'stacked',
        series: [{ id: 'a', label: 'A', data: [{ x: 'Jan', y: -1 }] }],
      }),
    ).toThrow('rule=negative-stacked-area');
  });

  test('legend toggle hides area geometry', async () => {
    const { getByRole, container } = render(AreaChart, { label: 'Usage trend', series });
    const button = getByRole('button', { name: 'Usage' });
    expect(container.querySelectorAll('[data-cinder-series-id="usage"]').length).toBeGreaterThan(0);

    await fireEvent.click(button);

    expect(container.querySelectorAll('[data-cinder-series="usage"]').length).toBe(0);
    expect(container.querySelectorAll('[data-cinder-series-id="usage"]').length).toBe(0);
  });

  test('svg has an accessible title matching the label when data is present', () => {
    const { container } = render(AreaChart, { label: 'Usage trend', series });
    const svg = container.querySelector('svg');
    const title = svg?.querySelector('title');

    expect(svg?.getAttribute('role')).toBeNull();
    expect(title).not.toBeNull();
    expect(title?.textContent).toBe('Usage trend');
    expect(svg?.getAttribute('aria-labelledby')).toBeTruthy();
  });

  test('svg has no title and is aria-hidden when loading', () => {
    const { container } = render(AreaChart, { label: 'Usage trend', loading: true, series });
    const svg = container.querySelector('svg');

    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    expect(svg?.querySelector('title')).toBeNull();
  });

  test('svg has no title and is aria-hidden when empty', () => {
    const { container } = render(AreaChart, { label: 'Usage trend', series: [] });
    const svg = container.querySelector('svg');

    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    expect(svg?.querySelector('title')).toBeNull();
  });

  test('interactive focus targets are not inside an img-role element', () => {
    const { container } = render(AreaChart, { label: 'Usage trend', series });
    const svg = container.querySelector('svg');

    // The svg must not carry role="img" — that is a leaf role that forbids
    // interactive descendants (nested-interactive axe violation).
    expect(svg?.getAttribute('role')).toBeNull();
    // The interactive buttons must still be present and focusable.
    const buttons = container.querySelectorAll('[role="img"][tabindex="0"]');
    expect(buttons.length).toBeGreaterThan(0);
  });

  test('loading state renders the loading indicator and hides the SVG', () => {
    const { getByText, container } = render(AreaChart, {
      label: 'Loading',
      loading: true,
      series,
    });

    expect(getByText('Loading chart…')).toBeTruthy();
    expect(container.querySelector('[data-cinder-loading]')).not.toBeNull();
    expect(container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  test('loading state renders no tabbable focus targets or plot marks even with non-empty series', () => {
    const { container } = render(AreaChart, {
      label: 'Loading',
      loading: true,
      series,
    });

    // The svg itself is aria-hidden while loading; nothing inside it may be
    // reachable by keyboard, or a Tab press lands on a hidden focus target.
    expect(container.querySelectorAll('[role="img"][tabindex="0"]').length).toBe(0);
    expect(container.querySelectorAll('.cinder-area-chart__area').length).toBe(0);
  });

  test('non-loading, non-empty state renders plot marks', () => {
    const { container } = render(AreaChart, {
      label: 'Usage trend',
      series,
    });

    expect(container.querySelectorAll('.cinder-area-chart__area').length).toBeGreaterThan(0);
  });

  test('loading state clears an active tooltip', async () => {
    const { getByRole, queryByText, rerender } = render(AreaChart, {
      label: 'Usage trend',
      tooltip: true,
      series,
    });

    await fireEvent.focus(getByRole('img', { name: 'Usage, Jan, 30' }));
    expect(queryByText('Jan: 30')).toBeTruthy();

    await rerender({ label: 'Usage trend', loading: true, tooltip: true, series });
    expect(queryByText('Jan: 30')).toBeNull();
  });

  test('empty state renders the default fallback and silences the SVG', () => {
    const { getByText, container } = render(AreaChart, {
      label: 'Empty',
      series: [],
    });

    expect(getByText('No chart data')).toBeTruthy();
    expect(container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  test('keyboard focus shows the tooltip; Escape clears it', async () => {
    const { getByRole, queryByText } = render(AreaChart, {
      label: 'Usage trend',
      tooltip: true,
      series,
    });
    const target = getByRole('img', { name: 'Usage, Jan, 30' });

    await fireEvent.focus(target);
    expect(queryByText('Jan: 30')).toBeTruthy();

    await fireEvent.keyDown(target, { key: 'Escape' });
    expect(queryByText('Jan: 30')).toBeNull();
  });

  test('a point tooltip stays a floating label on a phone, never a docked sheet', async () => {
    setTestViewportWidth(375);
    try {
      const { getByRole } = render(AreaChart, { label: 'Usage trend', tooltip: true, series });
      await fireEvent.focus(getByRole('img', { name: 'Usage, Jan, 30' }));
      const tooltip = document.body.querySelector('[role="tooltip"]');
      expect(tooltip).not.toBeNull();
      expect(tooltip?.closest('[data-cinder-sheet]')).toBeNull();
      expect(document.body.querySelector('dialog.cinder-drawer')).toBeNull();
    } finally {
      setTestViewportWidth(DEFAULT_TEST_VIEWPORT.width);
    }
  });

  test('keyboard focus renders one visual-only SVG focus-ring layer', async () => {
    const { container, getByRole } = render(AreaChart, { label: 'Usage trend', series });
    const target = getByRole('img', { name: 'Usage, Jan, 30' });

    await fireEvent.focus(target);
    expect(container.querySelector('.cinder-area-chart__focus-ring-layer')).toBeNull();
    await fireEvent.blur(target);
    await fireEvent.keyDown(window, { key: 'Tab' });
    await fireEvent.focus(target);

    expect(target.getAttribute('data-cinder-series-id')).toBe('usage');
    expect(target.getAttribute('data-cinder-focus-ring-active')).toBe('true');
    const layers = container.querySelectorAll('.cinder-area-chart__focus-ring-layer');
    expect(layers.length).toBe(1);
    const layer = layers[0];
    expect(layer?.getAttribute('aria-hidden')).toBe('true');
    expect(layer?.getAttribute('tabindex')).toBeNull();
    expect(layer?.getAttribute('role')).toBeNull();
    expect(layer?.getAttribute('aria-label')).toBeNull();
    expect(layer?.querySelectorAll('.cinder-area-chart__focus-ring').length).toBeGreaterThan(0);
    expect(layer?.querySelectorAll('[tabindex], [role], [aria-label]').length).toBe(0);
  });

  test('pointer input hides a keyboard focus-ring layer without clearing the focused tooltip', async () => {
    const { container, getByRole, queryByText } = render(AreaChart, {
      label: 'Usage trend',
      tooltip: true,
      series,
    });
    const target = getByRole('img', { name: 'Usage, Jan, 30' });

    await fireEvent.keyDown(window, { key: 'Tab' });
    await fireEvent.focus(target);
    expect(container.querySelector('.cinder-area-chart__focus-ring-layer')).not.toBeNull();
    expect(queryByText('Jan: 30')).toBeTruthy();

    await fireEvent.pointerDown(window);

    expect(target.getAttribute('data-cinder-focus-ring-active')).toBeNull();
    expect(container.querySelector('.cinder-area-chart__focus-ring-layer')).toBeNull();
    expect(target.getAttribute('aria-describedby')).toBeTruthy();
    expect(queryByText('Jan: 30')).toBeTruthy();
  });

  test('hiding the focused series clears focus-ring and tooltip state', async () => {
    const { container, getByRole, queryByText } = render(AreaChart, {
      label: 'Usage trend',
      tooltip: true,
      series,
    });
    const target = getByRole('img', { name: 'Usage, Jan, 30' });

    await fireEvent.keyDown(window, { key: 'Tab' });
    await fireEvent.focus(target);
    expect(container.querySelector('.cinder-area-chart__focus-ring-layer')).not.toBeNull();

    await fireEvent.click(getByRole('button', { name: 'Usage' }));

    expect(container.querySelectorAll('[data-cinder-series-id="usage"]').length).toBe(0);
    expect(container.querySelector('.cinder-area-chart__focus-ring-layer')).toBeNull();
    expect(queryByText('Jan: 30')).toBeNull();
    expect(document.activeElement).not.toBe(target);
  });

  test('controlled hiddenSeriesIds clears stale focus-ring and tooltip state without a legend click', async () => {
    const { container, getByRole, queryByText, rerender } = render(AreaChart, {
      label: 'Usage trend',
      tooltip: true,
      series,
    });
    const target = getByRole('img', { name: 'Usage, Jan, 30' });

    await fireEvent.keyDown(window, { key: 'Tab' });
    await fireEvent.focus(target);
    expect(container.querySelector('.cinder-area-chart__focus-ring-layer')).not.toBeNull();
    expect(queryByText('Jan: 30')).toBeTruthy();

    await rerender({ label: 'Usage trend', hiddenSeriesIds: ['usage'], tooltip: true, series });

    expect(container.querySelectorAll('[data-cinder-series-id="usage"]').length).toBe(0);
    expect(container.querySelector('.cinder-area-chart__focus-ring-layer')).toBeNull();
    expect(queryByText('Jan: 30')).toBeNull();
    expect(document.activeElement).not.toBe(target);
  });

  test('arrow keys move DOM focus to the active target', async () => {
    const { container, getByRole, queryByText } = render(AreaChart, {
      label: 'Usage trend',
      tooltip: true,
      series,
    });
    const firstTarget = getByRole('img', { name: 'Usage, Jan, 30' });
    const secondTarget = getByRole('img', { name: 'Storage, Jan, 15' });

    await fireEvent.focus(firstTarget);
    expect(container.querySelector('.cinder-area-chart__focus-ring-layer')).toBeNull();
    await fireEvent.keyDown(firstTarget, { key: 'ArrowRight' });

    expect(document.activeElement).toBe(secondTarget);
    expect(secondTarget.getAttribute('data-cinder-focus-ring-active')).toBe('true');
    expect(container.querySelectorAll('.cinder-area-chart__focus-ring-layer').length).toBe(1);
    expect(secondTarget?.getAttribute('aria-describedby')).toBeTruthy();
    expect(queryByText('Jan: 15')).toBeTruthy();
  });

  test('pointer hover does not override the focused target description', async () => {
    const { container, getByRole, queryByText } = render(AreaChart, {
      label: 'Usage trend',
      tooltip: true,
      series,
    });
    const focusedTarget = getByRole('img', { name: 'Usage, Jan, 30' });
    const hoveredTarget = getByRole('img', { name: 'Storage, Jan, 15' });
    const hitSurface = container.querySelector('.cinder-area-chart__hit-surface');

    await fireEvent.focus(focusedTarget);
    await fireEvent.pointerMove(hitSurface!, {
      clientX: Number(hoveredTarget.getAttribute('cx')),
      clientY: Number(hoveredTarget.getAttribute('cy')),
    });
    await fireEvent.pointerLeave(hitSurface!);

    expect(focusedTarget.getAttribute('aria-describedby')).toBeTruthy();
    expect(queryByText('Jan: 30')).toBeTruthy();
    expect(queryByText('Jan: 15')).toBeNull();
  });

  test('renders formatted axis tick labels', () => {
    const { getAllByText } = render(AreaChart, {
      label: 'Usage trend',
      xAxis: { format: (value: ChartXValue) => `Month ${String(value)}` },
      yAxis: { format: (value: ChartXValue) => `${String(value)} GB` },
      series: [{ id: 'usage', label: 'Usage', data: [{ x: 'Jan', y: 30 }] }],
    });

    expect(getAllByText('Month Jan').length).toBeGreaterThan(0);
    expect(getAllByText('30 GB').length).toBeGreaterThan(0);
  });

  test('hides the data table when dataTableVisibility is "hidden"', () => {
    const { container, queryByText } = render(AreaChart, {
      label: 'Hidden table',
      series,
      dataTableVisibility: 'hidden',
      maximumInteractivePoints: 1,
    });

    expect(container.querySelector('table')).toBeNull();
    expect(queryByText('Use the data table to inspect this chart with a keyboard.')).toBeNull();
  });

  test('hiding all series reveals the empty state', async () => {
    const { getByRole, getByText } = render(AreaChart, { label: 'Usage trend', series });
    await fireEvent.click(getByRole('button', { name: 'Usage' }));
    await fireEvent.click(getByRole('button', { name: 'Storage' }));
    expect(getByText('No chart data')).toBeTruthy();
  });
});

describe('AreaChart tooltip placement', () => {
  test('the readout for a point at the plot start opens toward the plot, clear of the y axis', async () => {
    const { getByRole } = render(AreaChart, { label: 'Usage trend', tooltip: true, series });
    await fireEvent.focus(getByRole('img', { name: 'Usage, Jan, 30' }));
    const panel = document.body.querySelector('[data-cinder-placement]');
    // Beside the point on the plot side, lined up below a rising series: never over the axis.
    expect(panel?.getAttribute('data-cinder-placement')).toBe('right-start');
  });
});

describe('AreaChart legend', () => {
  test('a stacked chart says its bands add up', () => {
    const { container } = render(AreaChart, { label: 'Usage trend', mode: 'stacked', series });
    expect(container.querySelector('.cinder-area-chart__legend-note')?.textContent).toContain(
      'Stacked',
    );
  });

  test('a one-series legend is a plain key with nothing to press', () => {
    const { container } = render(AreaChart, { label: 'Usage trend', series: [series[0]!] });
    expect(container.querySelector('.cinder-area-chart__legend-key')).not.toBeNull();
    expect(container.querySelector('.cinder-area-chart__legend button')).toBeNull();
  });
});
