<script lang="ts" module>
  export const title = 'Single ring';
  export const description =
    'One ring showing how much storage is used, with the percentage in the centre.';
</script>

<script lang="ts">
  import { RingChart } from '@lostgradient/cinder';

  const series = [{ id: 'storage', label: 'Storage used', value: 72 }];
</script>

<RingChart
  label="Storage used"
  {series}
  centerValue="72%"
  centerLabel="Used"
  legendPosition="none"
/>
