<script lang="ts">
  import { default as RingChart } from '@lostgradient/chart/components/ring-chart/index.ts';

  const series = [
    { id: 'subscribed', label: 'Subscribed', value: 82 },
    { id: 'active', label: 'Active', value: 64 },
    { id: 'engaged', label: 'Engaged', value: 41 },
  ];
</script>

<RingChart label="Audience engagement" {series} centerLabel="Active users" centerValue="1,000" />
