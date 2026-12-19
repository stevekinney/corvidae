<script lang="ts">
  import { default as RadarChart } from '@lostgradient/chart/components/radar-chart/index.ts';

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
  ];
</script>

<RadarChart label="Product comparison" {axes} {series} />
