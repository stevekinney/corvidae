<script lang="ts" module>
  export const title = 'Title with an identifier';
  export const description =
    'The title snippet emits phrasing content. Pass titleText as the plain-text title.';
</script>

<script lang="ts">
  import { Button, Drawer } from '@lostgradient/cinder';

  let open = $state(false);
</script>

<Button label="Open event" onclick={() => (open = true)} />
<Drawer bind:open titleText="Event 12">
  {#snippet title()}Event <code>12</code>{/snippet}
  <p>The activity task completed.</p>
</Drawer>
