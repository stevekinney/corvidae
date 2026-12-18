<script lang="ts" module>
  export const title = 'A headline with an inline status';
  export const description =
    'The headline includes an inline badge inside the value. A caveat under it says what the value measures, so the headline is never a bare fragment.';
</script>

<script lang="ts">
  import { Badge, Spotlight } from '@lostgradient/cinder';
</script>

<Spotlight caveatTone="neutral">
  {#snippet value()}Its last 2 runs <Badge size="sm" variant="danger">Failed</Badge>{/snippet}
  {#snippet caveat()}Pipeline status, checked 3 min ago{/snippet}
</Spotlight>
