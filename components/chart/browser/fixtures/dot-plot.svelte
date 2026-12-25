<script lang="ts">
  import { default as DotPlot } from '@lostgradient/chart/components/dot-plot/index.ts';

  const series = [
    {
      id: 'latency',
      label: 'Response time',
      observations: [
        { category: 'Before', value: 120, pairId: 'checkout' },
        { category: 'After', value: 84, pairId: 'checkout' },
        { category: 'Before', value: 96 },
      ],
    },
  ];
</script>

<div id="example-mount-dot-plot">
  <DotPlot
    label="Response times"
    categories={['Before', 'After']}
    {series}
    dataTableVisibility="visible"
  />
</div>
<div id="example-mount-loading">
  <DotPlot label="Loading response times" loading categories={[]} series={[]} />
</div>
