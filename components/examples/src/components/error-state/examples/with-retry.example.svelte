<script lang="ts" module>
  export const title = 'With retry';
  export const description =
    'A failed query with a fault code, a retry button, and the retry count in the state’s own status line.';
</script>

<script lang="ts">
  import { ErrorState } from '@lostgradient/cinder';

  let attempts = $state(0);
</script>

<ErrorState
  title="Couldn’t load runs"
  description="The server did not respond in time."
  detail="E_TIMEOUT"
  retryStatus={`Retried ${attempts} times.`}
  onRetry={() => (attempts += 1)}
/>
