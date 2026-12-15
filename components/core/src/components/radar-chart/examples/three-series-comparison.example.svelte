<script lang="ts" module>
  export const title = 'Comparing three series';
  export const description =
    'Three products compared across the same axes, with a legend that toggles series and a tooltip.';
</script>

<script lang="ts">
  import { RadarChart } from '@lostgradient/cinder';

  const axes = [
    { id: 'speed', label: 'Speed' },
    { id: 'reliability', label: 'Reliability' },
    { id: 'comfort', label: 'Comfort' },
    { id: 'safety', label: 'Safety' },
    { id: 'efficiency', label: 'Efficiency' },
    { id: 'design', label: 'Design' },
  ];
  const series = [
    {
      id: 'a',
      label: 'Product A',
      values: { speed: 72, reliability: 88, comfort: 64, safety: 92, efficiency: 58, design: 76 },
    },
    {
      id: 'b',
      label: 'Product B',
      values: { speed: 90, reliability: 62, comfort: 80, safety: 70, efficiency: 84, design: 55 },
    },
    {
      id: 'c',
      label: 'Product C',
      values: { speed: 55, reliability: 74, comfort: 92, safety: 66, efficiency: 72, design: 90 },
    },
  ];
  let hiddenSeriesIds = $state<string[]>([]);
</script>

<RadarChart
  label="Product comparison"
  {axes}
  {series}
  bind:hiddenSeriesIds
  legendPosition="bottom"
  tooltip
/>
