<script lang="ts">
  import Badge from '@lostgradient/cinder/components/badge/badge.svelte';
  import Spotlight from '@lostgradient/spotlight/components/spotlight/spotlight.svelte';
</script>

<Spotlight>
  {#snippet value()}Its last 2 runs <Badge size="sm" variant="danger">Failed</Badge>{/snippet}
</Spotlight>
