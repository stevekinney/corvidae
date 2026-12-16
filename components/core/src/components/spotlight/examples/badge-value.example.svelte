<script lang="ts" module>
  export const title = 'A headline with an inline status';
  export const description = 'The headline includes an inline badge inside the value.';
</script>

<script lang="ts">
  import { Badge, Spotlight } from '@lostgradient/cinder';
</script>

<Spotlight>
  {#snippet value()}Its last 2 runs <Badge size="sm" variant="danger">Failed</Badge>{/snippet}
</Spotlight>
