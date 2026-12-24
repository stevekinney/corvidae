<script lang="ts" module>
  export const title = 'Reference lines';
  export const description = 'A spending ceiling and the month a change shipped, as named lines.';
</script>

<script lang="ts">
  import { LineChart } from '@lostgradient/cinder';

  const series = [
    {
      id: 'spend',
      label: 'Spend',
      data: [
        { x: 'Jan', y: 24 },
        { x: 'Feb', y: 38 },
        { x: 'Mar', y: 51 },
        { x: 'Apr', y: 72 },
      ],
    },
  ];
</script>

<LineChart
  label="Spending against its ceiling"
  {series}
  yAxis={{ label: 'USD thousands' }}
  referenceLines={[
    { axis: 'y', value: 80, label: 'Ceiling', lineStyle: 'dashed' },
    { axis: 'x', value: 'Feb', label: 'New pricing', lineStyle: 'solid' },
  ]}
/>
