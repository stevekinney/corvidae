<script lang="ts">
  import { AreaChart } from '../area-chart/index.ts';
  import { BarChart } from '../bar-chart/index.ts';
  import { LineChart } from './index.ts';

  const months = ['January', 'February', 'March', 'April', 'May', 'June'];
  const monthly = (values: number[]) => months.map((x, index) => ({ x, y: values[index]! }));

  const spending = [
    {
      id: 'compute',
      label: 'Compute and container hours',
      data: monthly([22, 31, 44, 52, 63, 78]),
    },
    {
      id: 'storage',
      label: 'Object storage and backups',
      data: monthly([48, 46, 45, 49, 51, 55]),
    },
  ];
  // Three lines that finish at the same value, so their end labels have to move apart.
  const converging = [
    { id: 'cached', label: 'Cached responses', data: monthly([10, 20, 30, 40, 50, 60]) },
    { id: 'edge', label: 'Edge-rendered pages', data: monthly([30, 36, 42, 48, 54, 60]) },
    {
      id: 'origin',
      label: 'Origin requests, including retries',
      data: monthly([90, 84, 78, 72, 66, 60]),
    },
  ];
  const styled = [
    {
      id: 'solid',
      label: 'Solid (measured)',
      lineStyle: 'solid' as const,
      data: monthly([12, 18, 25, 31, 40, 46]),
    },
    {
      id: 'dashed',
      label: 'Dashed (forecast)',
      lineStyle: 'dashed' as const,
      data: monthly([30, 36, 41, 50, 58, 66]),
    },
    {
      id: 'dotted',
      label: 'Dotted (last year)',
      lineStyle: 'dotted' as const,
      data: monthly([50, 52, 57, 61, 70, 82]),
    },
  ];
  const tickets = [
    { month: 'January', open: 24, closed: 40 },
    { month: 'February', open: 36, closed: 52 },
    { month: 'March', open: 58, closed: 71 },
  ];
  const ticketSeries = [
    { id: 'open', label: 'Opened tickets', valueKey: 'open' },
    { id: 'closed', label: 'Closed tickets', valueKey: 'closed' },
  ];
</script>

<div class="chart-annotations">
  <div data-testid="annotated">
    <LineChart
      label="Monthly infrastructure spending in thousands"
      series={spending}
      yAxis={{ label: 'Thousands of dollars' }}
      referenceLines={[
        { axis: 'y', value: 90, label: 'Approved monthly ceiling', lineStyle: 'dashed' },
        { axis: 'x', value: 'March', label: 'Migration shipped', lineStyle: 'solid' },
      ]}
      markers={[{ seriesId: 'compute', x: 'April', label: 'Compute passes storage' }]}
    />
  </div>
  <div data-testid="annotated-area">
    <AreaChart
      label="Monthly infrastructure spending, as areas"
      series={spending}
      referenceLines={[
        { axis: 'y', value: 90, label: 'Approved monthly ceiling', lineStyle: 'dashed' },
        { axis: 'x', value: 'March', label: 'Migration shipped', lineStyle: 'solid' },
      ]}
      markers={[{ seriesId: 'compute', x: 'April', label: 'Compute passes storage' }]}
    />
  </div>
  <div data-testid="end-labels">
    <LineChart
      label="Requests served by each layer"
      series={converging}
      endLabelsVisible
      legendPosition="none"
    />
  </div>
  <div data-testid="clipped">
    <LineChart
      label="Spending with a fixed range"
      series={spending}
      yAxis={{ minimum: 35, maximum: 65 }}
      endLabelsVisible
    />
  </div>
  <div data-testid="line-styles">
    <LineChart label="Signups against forecast" series={styled} />
  </div>
  <div data-testid="vertical-bars">
    <BarChart
      label="Support tickets by month"
      data={tickets}
      categoryKey="month"
      series={ticketSeries}
      referenceLines={[
        { axis: 'y', value: 60, label: 'Team capacity', lineStyle: 'dashed' },
        { axis: 'x', value: 'February', label: 'New on-call rota', lineStyle: 'solid' },
      ]}
    />
  </div>
  <div data-testid="horizontal-bars">
    <BarChart
      label="Support tickets by month, across"
      data={tickets}
      categoryKey="month"
      series={ticketSeries}
      orientation="horizontal"
      referenceLines={[
        { axis: 'x', value: 60, label: 'Team capacity', lineStyle: 'dashed' },
        { axis: 'y', value: 'February', label: 'New on-call rota', lineStyle: 'solid' },
      ]}
    />
  </div>
</div>

<style>
  .chart-annotations {
    display: grid;
    gap: var(--cinder-space-6);
  }
</style>
