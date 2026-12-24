<script lang="ts" module>
  export const title = 'Line styles';
  export const description = 'Each series picks a solid, dashed or dotted line.';
</script>

<script lang="ts">
  import { LineChart } from '@lostgradient/cinder';

  const months = ['Jan', 'Feb', 'Mar'];
  const monthly = (values: number[]) => months.map((x, index) => ({ x, y: values[index]! }));
  const series = [
    { id: 'actual', label: 'Actual', lineStyle: 'solid' as const, data: monthly([12, 19, 27]) },
    {
      id: 'forecast',
      label: 'Forecast',
      lineStyle: 'dashed' as const,
      data: monthly([14, 22, 33]),
    },
    { id: 'prior', label: 'Last year', lineStyle: 'dotted' as const, data: monthly([9, 11, 16]) },
  ];
</script>

<LineChart label="Signups" {series} />
