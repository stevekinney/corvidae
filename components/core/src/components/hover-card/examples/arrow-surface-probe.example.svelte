<script lang="ts" module>
  export const title = 'Arrow indicator';
  export const description =
    'Opens with its pointer arrow visible, pointing back at the trigger that opened it.';
</script>

<script lang="ts">
  import { Button, HoverCard } from '@lostgradient/cinder';

  let open = $state(true);
</script>

<!-- The card opens below its trigger, so the room is reserved under the row, not above it. -->
<div
  style="display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; padding-block-end: 9rem;"
>
  <Button onclick={() => (open = true)}>Show card</Button>
  <Button onclick={() => (open = false)}>Hide card</Button>

  <HoverCard bind:open arrowVisible>
    {#snippet trigger()}
      <Button variant="link">Arrow indicator</Button>
    {/snippet}

    <strong>Arrow indicator</strong>
    <p>The arrow points back at the link that opened this card.</p>
  </HoverCard>
</div>
