<script lang="ts" module>
  export const title = 'Title with an identifier';
  export const description =
    'The title snippet emits phrasing content. Pass titleText as the plain-text title.';
</script>

<script lang="ts">
  import { Callout } from '@lostgradient/cinder';
</script>

<Callout titleText="Update 12">
  {#snippet title()}Update <code>12</code>{/snippet}
  The update is waiting for a worker.
</Callout>
