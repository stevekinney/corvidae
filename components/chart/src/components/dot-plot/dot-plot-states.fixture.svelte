<!--
  DotPlot's states for the browser suite: plain, paired and interval data, long labels, many
  categories and no data. It reads no browser global, so `dot-plot-gantt.playwright.ts` also
  renders it on the server and serves the HTML without scripts.
-->
<script lang="ts">
  import DotPlot from './dot-plot.svelte';

  const conditions = ['Before', 'After'];
  const paired = [
    {
      id: 'load',
      label: 'Load time',
      observations: [
        { category: 'Before', value: 2.4, pairId: 'home' },
        { category: 'After', value: 1.3, pairId: 'home' },
        { category: 'Before', value: 3.1, pairId: 'search' },
        { category: 'After', value: 2.2, pairId: 'search' },
        ...Array.from({ length: 10 }, () => ({ category: 'Before', value: 1.8 })),
      ],
    },
    {
      id: 'render',
      label: 'Render time',
      estimates: [
        { category: 'Before', value: 1.2, low: 0.8, high: 1.9 },
        { category: 'After', value: 0.7, low: 0.5, high: 0.9 },
      ],
    },
  ];
  const long = [
    'Internationalization and localization pipeline',
    'Accessibilityconformanceverification',
    'Release',
    'Payments reconciliation',
    'Search',
  ];
  const longSeries = [
    {
      id: 'a',
      label: 'A series with a deliberately long name that has to wrap inside the legend',
      observations: long.map((category, index) => ({ category, value: 10 + index * 7 })),
    },
  ];
  const weeks = Array.from({ length: 14 }, (_, index) => `Week ${index + 1}`);
  const weekly = [
    {
      id: 'runs',
      label: 'Runs',
      observations: weeks.map((category, index) => ({ category, value: 3 + ((index * 5) % 7) })),
    },
  ];
  const limited = [
    {
      id: 'observed',
      label: 'Observed',
      observations: [
        { category: 'Below', value: 1 },
        // A pair whose line crosses the upper limit, and a value standing exactly on it.
        { category: 'Within', value: 14, pairId: 'run' },
        { category: 'Above', value: 31, pairId: 'run' },
        { category: 'Above', value: 38 },
        { category: 'Above', value: 20 },
      ],
    },
    {
      id: 'estimated',
      label: 'Estimated',
      estimates: [
        { category: 'Below', value: 8, low: 4, high: 14 },
        { category: 'Within', value: 18, low: 8, high: 24 },
        { category: 'Above', value: 40, low: 35, high: 45 },
      ],
    },
  ];
</script>

<div class="dot-plot-states">
  <div data-testid="paired">
    <DotPlot label="Paired and estimated" categories={conditions} series={paired} />
  </div>
  <div data-testid="long">
    <DotPlot
      label="Long labels"
      categories={long}
      series={longSeries}
      yAxis={{ label: 'Minutes', maximum: 30 }}
      xAxis={{ label: 'Workstream' }}
    />
  </div>
  <div data-testid="limits">
    <DotPlot
      label="Beyond the limits"
      categories={['Below', 'Within', 'Above']}
      series={limited}
      yAxis={{ minimum: 10, maximum: 20 }}
    />
  </div>
  <div data-testid="crowded">
    <DotPlot label="Weekly runs" categories={weeks} series={weekly} />
  </div>
  <div data-testid="loading">
    <DotPlot label="Loading" categories={[]} series={[]} loading />
  </div>
  <div data-testid="empty">
    <DotPlot label="No data" categories={[]} series={[]} />
  </div>
</div>

<style>
  .dot-plot-states {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--cinder-space-8);
  }
</style>
