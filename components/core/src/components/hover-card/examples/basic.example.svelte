<script lang="ts" module>
  export const title = 'Basic hover card';
  export const description =
    'A rich non-interactive preview that opens on hover or focus. Touch has no hover, so in an application the trigger is a real link whose destination shows the same information.';
  export const featured = true;
</script>

<script lang="ts">
  import { Button, HoverCard } from '@lostgradient/cinder';
</script>

<HoverCard>
  {#snippet trigger()}
    <Button variant="link">Ada Lovelace</Button>
  {/snippet}

  <strong>Ada Lovelace</strong>
  <p>Mathematician, writer, and early computing collaborator.</p>
</HoverCard>
