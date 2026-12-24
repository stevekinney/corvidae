<script lang="ts" module>
  export const title = 'Estimates with intervals';
  export const description = 'Two series of measurements, each with its uncertainty.';
</script>

<script lang="ts">
  import { DotPlot } from '@lostgradient/cinder';

  const categories = ['Parser', 'Renderer', 'Compiler'];
  const series = [
    {
      id: 'current',
      label: 'Current',
      estimates: [
        { category: 'Parser', value: 42, low: 38, high: 47 },
        { category: 'Renderer', value: 61, low: 52, high: 70 },
        { category: 'Compiler', value: 35, low: 33, high: 38 },
      ],
    },
    {
      id: 'candidate',
      label: 'Candidate',
      estimates: [
        { category: 'Parser', value: 36, low: 33, high: 40 },
        { category: 'Renderer', value: 55, low: 44, high: 63 },
        { category: 'Compiler', value: 37, low: 34, high: 41 },
      ],
    },
  ];
</script>

<DotPlot
  label="Benchmark time with 95% intervals"
  {categories}
  {series}
  yAxis={{ label: 'Milliseconds' }}
/>
