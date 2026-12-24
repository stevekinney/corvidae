/// <reference lib="dom" />
import { afterAll, afterEach, describe, expect, spyOn, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';
import type { ChartScrubReadout } from '../chart.types.ts';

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
const { default: LineChart } = await import('./line-chart.svelte');
const { default: AreaChart } = await import('../area-chart/area-chart.svelte');
const { default: BoundChart } = await import('../../test/fixtures/bound-selection.fixture.svelte');

afterEach(() => cleanup());

const months = Array.from({ length: 25 }, (_, index) => `M${index + 1}`);
const series = ['Alpha', 'Beta', 'Gamma'].map((label, seriesIndex) => ({
  id: label,
  label,
  data: months.map((x, index) => ({ x, y: index + seriesIndex * 100 })),
}));
// Beta has no value at M2.
series[1]!.data[1] = { x: 'M2', y: null as unknown as number };

const slider = (container: HTMLElement) =>
  container.querySelector<SVGRectElement>('[role="slider"]')!;
const current = (container: HTMLElement) => slider(container).getAttribute('aria-valuenow');
const valueText = (container: HTMLElement) => slider(container).getAttribute('aria-valuetext');
const rows = () =>
  [...document.body.querySelectorAll('[role="tooltip"] .cinder-chart-tooltip__entry')].map((row) =>
    row.textContent?.trim(),
  );
const crosshairX = (container: HTMLElement) =>
  container.querySelector('.cinder-chart-scrubber__crosshair')?.getAttribute('x1');

/** happy-dom lays nothing out, so the surface starts at 0 and `clientX` is a plot pixel. */
async function pointAt(container: HTMLElement, index: number): Promise<void> {
  const surface = slider(container);
  const step = Number(surface.getAttribute('width')) / months.length;
  await fireEvent.pointerMove(surface, { clientX: step * (index + 0.5) });
}

for (const [name, Chart] of [
  ['LineChart', LineChart],
  ['AreaChart', AreaChart],
] as const) {
  describe(`${name} in scrub mode`, () => {
    const props = { label: 'Trends', series, interactionMode: 'scrub' as const, tooltip: true };

    test('the plot is the one tab stop, a slider over the x values', () => {
      const { container } = render(Chart, props);

      expect(container.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
      expect(slider(container).getAttribute('aria-valuemin')).toBe('0');
      expect(slider(container).getAttribute('aria-valuemax')).toBe('24');
      expect(current(container)).toBe('0');
    });

    test('arrows move one, Page Up and Page Down ten, Home and End to the ends', async () => {
      const { container } = render(Chart, props);
      const press = (key: string) => fireEvent.keyDown(slider(container), { key });

      await press('ArrowRight');
      expect(current(container)).toBe('1');
      await press('PageUp');
      expect(current(container)).toBe('11');
      await press('ArrowLeft');
      expect(current(container)).toBe('10');
      await press('End');
      expect(current(container)).toBe('24');
      await press('PageUp');
      expect(current(container)).toBe('24');
      await press('PageDown');
      expect(current(container)).toBe('14');
      await press('Home');
      expect(current(container)).toBe('0');
      await press('PageDown');
      expect(current(container)).toBe('0');
      await press('ArrowLeft');
      expect(current(container)).toBe('0');
    });

    test('the tooltip reads every series after a pointer move and after an arrow key', async () => {
      const { container } = render(Chart, props);

      await pointAt(container, 2);
      expect(rows()).toEqual(['Alpha: 2', 'Beta: 102', 'Gamma: 202']);

      await fireEvent.keyDown(slider(container), { key: 'ArrowRight' });
      expect(rows()).toEqual(['Alpha: 3', 'Beta: 103', 'Gamma: 203']);
    });

    test('a series with no value says so, in the tooltip and in the value text', async () => {
      const { container } = render(Chart, props);

      await fireEvent.keyDown(slider(container), { key: 'ArrowRight' });

      expect(rows()).toEqual(['Alpha: 1', 'Beta: No value', 'Gamma: 201']);
      expect(valueText(container)).toBe('M2: Alpha 1, Beta No value, Gamma 201');
    });

    test('has no live region', async () => {
      const { container } = render(Chart, props);
      await fireEvent.focus(slider(container));
      await fireEvent.keyDown(slider(container), { key: 'ArrowRight' });

      expect(
        document.body.querySelector('[aria-live], [role="status"], [role="alert"], [role="log"]'),
      ).toBeNull();
    });

    test('starts at selectedX, and moves there when the caller sets it', async () => {
      const { container, rerender } = render(Chart, { ...props, selectedX: 'M5' });
      expect(current(container)).toBe('4');
      const first = crosshairX(container);
      expect(first).toBeTruthy();

      await rerender({ ...props, selectedX: 'M9' });
      expect(current(container)).toBe('8');
      expect(crosshairX(container)).not.toBe(first);

      await rerender({ ...props, selectedX: undefined });
      expect(current(container)).toBe('0');
      expect(crosshairX(container)).toBeUndefined();
    });

    test('Enter and a click select the current x and report it, and moving does not', async () => {
      const selected: unknown[] = [];
      const { container } = render(Chart, {
        ...props,
        onSelectedXChange: (value: unknown) => selected.push(value),
      });

      await fireEvent.keyDown(slider(container), { key: 'ArrowRight' });
      expect(selected).toEqual([]);
      await fireEvent.keyDown(slider(container), { key: 'Enter' });
      expect(selected).toEqual(['M2']);
      // Selecting the same value again is no change.
      await fireEvent.keyDown(slider(container), { key: 'Enter' });
      expect(selected).toEqual(['M2']);

      const step = Number(slider(container).getAttribute('width')) / months.length;
      await fireEvent.click(slider(container), { clientX: step * 6.5 });
      expect(selected).toEqual(['M2', 'M7']);
      expect(current(container)).toBe('6');
    });

    test('pointer leave and blur return the crosshair to the selection, or hide it', async () => {
      const { container, rerender } = render(Chart, props);
      await pointAt(container, 6);
      expect(crosshairX(container)).toBeTruthy();
      await fireEvent.pointerLeave(slider(container));
      expect(crosshairX(container)).toBeUndefined();
      expect(rows()).toEqual([]);

      await rerender({ ...props, selectedX: 'M3' });
      const selected = crosshairX(container);
      await fireEvent.focus(slider(container));
      await fireEvent.keyDown(slider(container), { key: 'End' });
      expect(crosshairX(container)).not.toBe(selected);
      await fireEvent.blur(slider(container));
      expect(crosshairX(container)).toBe(selected);
      expect(current(container)).toBe('2');
    });

    test('keeps a line at the selection while the reader scrubs elsewhere', async () => {
      const { container } = render(Chart, { ...props, selectedX: 'M3' });
      const selection = () => container.querySelector('.cinder-chart-scrubber__selection');
      expect(selection()).toBeNull();

      await pointAt(container, 6);
      expect(selection()?.getAttribute('x1')).toBeTruthy();
      expect(selection()?.getAttribute('x1')).not.toBe(crosshairX(container));
    });

    test('keeps each value in one unbroken piece beside its series name', async () => {
      const { container } = render(Chart, props);
      await fireEvent.keyDown(slider(container), { key: 'ArrowRight' });

      const values = [...document.body.querySelectorAll('.cinder-chart-tooltip__entry b')];
      expect(values.map((value) => value.textContent)).toEqual(['1', 'No value', '201']);
    });

    test('a selectedX outside the data counts as unset and warns, also once the data leaves it', async () => {
      const warn = spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const { container, rerender } = render(Chart, { ...props, selectedX: 'M25' });
        expect(current(container)).toBe('24');
        expect(warn).not.toHaveBeenCalled();

        const shorter = series.map((item) => ({ ...item, data: item.data.slice(0, 3) }));
        await rerender({ ...props, series: shorter, selectedX: 'M25' });
        expect(current(container)).toBe('0');
        expect(crosshairX(container)).toBeUndefined();
        expect(String(warn.mock.calls.at(-1)?.[0])).toContain('selectedX "M25" is not in the data');
      } finally {
        warn.mockRestore();
      }
    });

    test('leaves hidden series out', async () => {
      const { container } = render(Chart, { ...props, hiddenSeriesIds: ['Beta'] });
      await fireEvent.keyDown(slider(container), { key: 'ArrowRight' });

      expect(rows()).toEqual(['Alpha: 1', 'Gamma: 201']);
      expect(valueText(container)).toBe('M2: Alpha 1, Gamma 201');
    });

    test('cannot reach an x outside the axis range', async () => {
      const numeric = [
        { id: 'a', label: 'A', data: [0, 1, 2, 3, 4].map((x) => ({ x, y: x * 10 })) },
      ];
      const { container } = render(Chart, {
        ...props,
        series: numeric,
        xAxis: { minimum: 1, maximum: 3 },
      });
      expect(slider(container).getAttribute('aria-valuemax')).toBe('2');
      expect(valueText(container)).toBe('1: A 10');
      await fireEvent.keyDown(slider(container), { key: 'End' });
      expect(valueText(container)).toBe('3: A 30');
    });

    test('reads a value the y range clips, without a dot for it', async () => {
      const { container } = render(Chart, { ...props, yAxis: { maximum: 50 } });
      await fireEvent.keyDown(slider(container), { key: 'ArrowRight' });

      expect(valueText(container)).toBe('M2: Alpha 1, Beta No value, Gamma 201');
      expect(container.querySelectorAll('.cinder-chart-scrubber__dot')).toHaveLength(1);
    });

    test('works beside markers, with no point targets', () => {
      const { container } = render(Chart, {
        ...props,
        markers: [{ seriesId: 'Alpha', x: 'M3', label: 'Here' }],
      });

      expect(container.querySelectorAll('.cinder-chart-annotations__marker')).toHaveLength(1);
      expect(container.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
    });

    test('a single point is a slider with one value, and no data is no slider', async () => {
      const single = [{ id: 'a', label: 'A', data: [{ x: 'Jan', y: 1 }] }];
      const { container, rerender } = render(Chart, { ...props, series: single });
      await fireEvent.keyDown(slider(container), { key: 'PageUp' });
      expect(slider(container).getAttribute('aria-valuemax')).toBe('0');
      expect(current(container)).toBe('0');

      await rerender({ ...props, series: [] });
      expect(container.querySelector('[role="slider"]')).toBeNull();
    });

    test('keeps one tab stop for 2,000 points', () => {
      const many = [
        { id: 'a', label: 'A', data: Array.from({ length: 2000 }, (_, x) => ({ x, y: x % 7 })) },
      ];
      const { container } = render(Chart, {
        ...props,
        series: many,
        dataTableVisibility: 'hidden',
      });

      expect(container.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
      expect(slider(container).getAttribute('aria-valuemax')).toBe('1999');
    });

    test('asks no one to use the table above the point limit, which point mode does', () => {
      const guidance = 'Use the data table to inspect this chart with a keyboard.';
      const scrubbed = render(Chart, { ...props, maximumInteractivePoints: 1 });
      expect(scrubbed.queryByText(guidance)).toBeNull();
      cleanup();

      const pointed = render(Chart, { label: 'Trends', series, maximumInteractivePoints: 1 });
      expect(pointed.queryByText(guidance)).not.toBeNull();
    });

    test('a bound selectedX follows Enter and a click', async () => {
      const { container } = render(BoundChart, { chart: Chart, series });
      const bound = () => container.querySelector('[data-bound]')?.textContent;
      expect(bound()).toBe('none');

      await fireEvent.keyDown(slider(container), { key: 'ArrowRight' });
      await fireEvent.keyDown(slider(container), { key: 'Enter' });
      expect(bound()).toBe('M2');

      const step = Number(slider(container).getAttribute('width')) / months.length;
      await fireEvent.click(slider(container), { clientX: step * 6.5 });
      expect(bound()).toBe('M7');
    });

    const readers = {
      pointer: (container: HTMLElement) => pointAt(container, 2),
      keyboard: async (container: HTMLElement) => {
        await fireEvent.focus(slider(container));
        await fireEvent.keyDown(slider(container), { key: 'ArrowRight' });
      },
    };

    for (const [state, change] of [
      ['loading', { loading: true }],
      ['empty', { series: [] as typeof series }],
      ['every series hidden', { hiddenSeriesIds: ['Alpha', 'Beta', 'Gamma'] as string[] }],
      ['point mode', { interactionMode: 'point' as const }],
    ] as const) {
      for (const [reader, read] of Object.entries(readers)) {
        test(`drops the ${reader} readout for ${state}, and does not bring it back`, async () => {
          const shown = { ...props, loading: false, hiddenSeriesIds: [] };
          const { container, rerender } = render(Chart, shown);
          await read(container);
          expect(rows()).toHaveLength(3);

          await rerender({ ...shown, ...change });
          expect(rows()).toEqual([]);

          await rerender(shown);
          expect(rows()).toEqual([]);
        });
      }
    }

    const without = (index: number) =>
      series.map((item) => ({ ...item, data: item.data.filter((_, at) => at !== index) }));

    test('forgets a pointed x that leaves the data, also once it returns', async () => {
      const { container, rerender } = render(Chart, props);
      await readers.pointer(container);

      await rerender({ ...props, series: without(2) });
      expect(rows()).toEqual([]);

      await rerender(props);
      expect(rows()).toEqual([]);
    });

    test('a focused slider whose x leaves the data reads the first x, and stays there', async () => {
      const { container, rerender } = render(Chart, props);
      await readers.keyboard(container);

      await rerender({ ...props, series: without(1) });
      expect(rows()).toEqual(['Alpha: 0', 'Beta: 100', 'Gamma: 200']);

      await rerender(props);
      expect(rows()).toEqual(['Alpha: 0', 'Beta: 100', 'Gamma: 200']);
    });

    test('reads new values under an active cursor', async () => {
      const { container, rerender } = render(Chart, props);
      await readers.pointer(container);

      const doubled = series.map((item) => ({
        ...item,
        data: item.data.map((point) => ({ ...point, y: point.y * 2 })),
      }));
      await rerender({ ...props, series: doubled });
      expect(rows()).toEqual(['Alpha: 4', 'Beta: 204', 'Gamma: 404']);
    });

    test('gives a tooltip snippet every series', async () => {
      const tooltip = createRawSnippet<[ChartScrubReadout]>((readout) => ({
        render: () =>
          `<b data-readout>${readout().xLabel} ${readout()
            .entries.map((entry) => `${entry.label}=${entry.valueText}`)
            .join(';')}</b>`,
      }));
      const { container } = render(Chart, { ...props, tooltip });
      await fireEvent.focus(slider(container));

      expect(document.body.querySelector('[data-readout]')?.textContent).toBe(
        'M1 Alpha=0;Beta=100;Gamma=200',
      );
    });
  });
}
