<script lang="ts" module>
  export const title = 'Details trigger';
  export const description = 'A compact labelled trigger controls detail owned by its host.';
</script>

<script lang="ts">
  import { DisclosureTrigger } from '@lostgradient/cinder';

  let open = $state(false);
</script>

<DisclosureTrigger {open} controls="details" onclick={() => (open = !open)}
  >Details</DisclosureTrigger
>
{#if open}<p id="details">More detail.</p>{/if}
