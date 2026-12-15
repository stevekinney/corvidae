<script lang="ts">
  import { RingChart } from '@lostgradient/cinder';

  const series = [
    { id: 'subscribed', label: 'Subscribed', value: 82 },
    { id: 'active', label: 'Active', value: 64 },
    { id: 'engaged', label: 'Engaged', value: 41 },
  ];
</script>

<RingChart label="Audience engagement" {series} centerLabel="Active users" centerValue="1,000" />
