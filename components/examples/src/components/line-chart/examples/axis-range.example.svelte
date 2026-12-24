<script lang="ts" module>
  export const title = 'Fixed axis range';
  export const description = 'Both ends of the value axis are set, and data outside is clipped.';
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

<LineChart label="Spending between 30 and 60" {series} yAxis={{ minimum: 30, maximum: 60 }} />
