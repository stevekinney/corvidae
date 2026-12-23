/** Reference lines, markers, end labels, limits and line styles are all in the server HTML. */
import { describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';

const { prepareSvelteServerSources, renderSvelteOnServer } = await import('@lostgradient/testing');

const lineChartPath = fileURLToPath(new URL('./line-chart.svelte', import.meta.url));
const areaChartPath = fileURLToPath(new URL('../area-chart/area-chart.svelte', import.meta.url));
const barChartPath = fileURLToPath(new URL('../bar-chart/bar-chart.svelte', import.meta.url));
await prepareSvelteServerSources([lineChartPath, areaChartPath, barChartPath]);

const series = [
  {
    id: 'spend',
    label: 'Spend',
    lineStyle: 'dotted',
    data: [
      { x: 1, y: 20 },
      { x: 2, y: 45 },
      { x: 3, y: 90 },
    ],
  },
];
const annotations = {
  referenceLines: [{ axis: 'y', value: 60, label: 'Ceiling', lineStyle: 'dashed' }],
  markers: [{ seriesId: 'spend', x: 2, label: 'Crossover' }],
};
const shared = { label: 'Spending', series, yAxis: { minimum: 0, maximum: 80 }, ...annotations };

function expectAnnotated(html: string): void {
  expect(html).toContain('cinder-chart-annotations__reference-line');
  expect(html).toContain('cinder-chart-annotations__marker');
  expect(html).toContain('<clipPath');
  expect(html).toContain('stroke-dasharray="2 4"');
  expect(html).toContain('Reference line: Ceiling');
  expect(html).toContain('Marker: Crossover (Spend)');
}

describe('chart server HTML', () => {
  test('LineChart holds every annotation and end label', async () => {
    const html = await renderSvelteOnServer(lineChartPath, { ...shared, endLabelsVisible: true });

    expectAnnotated(html);
    expect(html).toContain('cinder-chart-end-labels__label');
  });

  test('AreaChart holds every annotation', async () => {
    expectAnnotated(await renderSvelteOnServer(areaChartPath, shared));
  });

  test('BarChart holds its reference lines', async () => {
    const html = await renderSvelteOnServer(barChartPath, {
      label: 'Tickets',
      data: [{ week: 'Week 1', open: 90 }],
      categoryKey: 'week',
      series: [{ id: 'open', label: 'Open', valueKey: 'open' }],
      yAxis: { maximum: 80 },
      referenceLines: annotations.referenceLines,
    });

    expect(html).toContain('cinder-chart-annotations__reference-line');
    expect(html).toContain('Reference line: Ceiling');
  });

  test('scrub mode renders its slider on the server', async () => {
    const html = await renderSvelteOnServer(lineChartPath, {
      label: 'Spending',
      series,
      interactionMode: 'scrub',
      selectedX: 2,
    });

    expect(html).toContain('role="slider"');
    expect(html).toContain('aria-valuenow="1"');
    expect(html).toContain('aria-valuetext="2: Spend 45"');
  });
});
