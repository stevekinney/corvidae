<script lang="ts">
  import { AreaChart } from '../area-chart/index.ts';
  import { LineChart } from './index.ts';

  const weeks = ['1 June', '8 June', '15 June', '22 June', '29 June', '6 July'];
  const weekly = (values: (number | null)[]) => weeks.map((x, index) => ({ x, y: values[index]! }));
  const series = [
    {
      id: 'median',
      label: 'Median response time',
      data: weekly([120, 132, 101, 134, 90, 111]),
    },
    {
      id: 'percentile',
      label: '95th percentile response time',
      data: weekly([420, 390, null, 405, 372, 398]),
    },
    {
      id: 'target',
      label: 'Service level objective',
      data: weekly([300, 300, 300, 300, 300, 300]),
    },
  ];
</script>

<div class="chart-scrub">
  <div data-testid="scrub">
    <LineChart
      label="Response time by week in milliseconds"
      {series}
      interactionMode="scrub"
      tooltip
    />
  </div>
  <div data-testid="scrub-selected">
    <AreaChart
      label="Response time with a selected week"
      {series}
      interactionMode="scrub"
      selectedX="22 June"
      tooltip
    />
  </div>
  <div data-testid="scrub-stacked">
    <AreaChart
      label="Response time by week, stacked"
      {series}
      mode="stacked"
      interactionMode="scrub"
      tooltip
    />
  </div>
</div>

<style>
  .chart-scrub {
    display: grid;
    gap: var(--cinder-space-6);
  }
</style>
