<script lang="ts">
  import { default as ConnectionIndicator } from '@lostgradient/connection-indicator/components/connection-indicator/index.ts';

  // `?status=connecting` draws the turning mark; the sweep's assertion state stays `live`.
  const status =
    new URLSearchParams(globalThis.location.search).get('status') === 'connecting'
      ? 'connecting'
      : 'live';
</script>

<ConnectionIndicator {status} />
