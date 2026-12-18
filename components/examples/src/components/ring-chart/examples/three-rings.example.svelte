<script lang="ts" module>
  export const title = 'Three rings with a centre value';
  export const description =
    'Three measures as concentric rings with a headline value in the centre and the legend beside the rings.';
</script>

<script lang="ts">
  import { RingChart } from '@lostgradient/cinder';

  const series = [
    { id: 'subscribed', label: 'Subscribed', value: 82 },
    { id: 'active', label: 'Active', value: 64 },
    { id: 'engaged', label: 'Engaged', value: 41 },
  ];
</script>

<RingChart
  label="Audience engagement"
  {series}
  description="Each ring is the percentage of the 1,000 people in the audience who reached that stage."
  valueFormatter={(value) => `${value}%`}
  centerLabel="People"
  centerValue="1,000"
  legendPosition="end"
/>
