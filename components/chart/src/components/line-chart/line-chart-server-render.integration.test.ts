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

const lineHtml = await renderSvelteOnServer(lineChartPath, { ...shared, endLabelsVisible: true });
const cutOffHtml = await renderSvelteOnServer(lineChartPath, {
  label: 'Spending',
  series,
  endLabelsVisible: true,
  xAxis: { maximum: 2.5 },
});
const areaHtml = await renderSvelteOnServer(areaChartPath, shared);
const barHtml = await renderSvelteOnServer(barChartPath, {
  label: 'Tickets',
  data: [{ week: 'Week 1', open: 90 }],
  categoryKey: 'week',
  series: [{ id: 'open', label: 'Open', valueKey: 'open' }],
  yAxis: { maximum: 80 },
  referenceLines: annotations.referenceLines,
});
const scrubHtml = await renderSvelteOnServer(lineChartPath, {
  label: 'Spending',
  series,
  interactionMode: 'scrub',
  selectedX: 2,
});

function expectAnnotated(html: string): void {
  expect(html).toContain('cinder-chart-annotations__reference-line');
  expect(html).toContain('cinder-chart-annotations__marker');
  expect(html).toContain('<clipPath');
  expect(html).toContain('stroke-dasharray="2 4"');
  expect(html).toContain('Reference line: Ceiling');
  expect(html).toContain('Marker: Crossover (Spend)');
}

/** The numbers a pattern's groups hold in the cut-off chart's HTML. */
const cutOffNumbers = (pattern: RegExp) => pattern.exec(cutOffHtml)!.slice(1).map(Number);

describe('chart server HTML', () => {
  test('LineChart holds every annotation and end label', () => {
    expectAnnotated(lineHtml);
    expect(lineHtml).toContain('cinder-chart-end-labels__label');
  });

  test('LineChart anchors an end label where a cut-off line leaves the plot', () => {
    const [clipWidth] = cutOffNumbers(/<clipPath[^>]*><rect[^>]*\swidth="([\d.]+)"/);
    const [x, y] = cutOffNumbers(/__leader" d="M([\d.]+),([\d.]+)L/);
    const [fromX, fromY, toX, toY] = cutOffNumbers(
      /__line[^>]*\sd="M[\d.]+,[\d.]+L([\d.]+),([\d.]+)L([\d.]+),([\d.]+)"/,
    );

    // The clip reaches 2px past each side of the plot, so the plot is 4 narrower.
    expect(x).toBeCloseTo(clipWidth! - 4, 1);
    expect(y).toBeCloseTo(fromY! + ((toY! - fromY!) * (x! - fromX!)) / (toX! - fromX!), 1);
  });

  test('AreaChart holds every annotation', () => {
    expectAnnotated(areaHtml);
  });

  test('BarChart holds its reference lines', () => {
    expect(barHtml).toContain('cinder-chart-annotations__reference-line');
    expect(barHtml).toContain('Reference line: Ceiling');
  });

  test('scrub mode renders its slider on the server', () => {
    expect(scrubHtml).toContain('role="slider"');
    expect(scrubHtml).toContain('aria-valuenow="1"');
    expect(scrubHtml).toContain('aria-valuetext="2: Spend 45"');
  });
});
