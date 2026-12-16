<script lang="ts" module>
  export const title = 'Details trigger';
  export const description = 'A compact labelled trigger controls detail owned by its host.';
</script>

<script lang="ts">
  import { DisclosureTrigger } from '@lostgradient/cinder';

  const detailsId = $props.id();
  let open = $state(false);
</script>

<DisclosureTrigger {open} controls={detailsId} onclick={() => (open = !open)}
  >Details</DisclosureTrigger
>
<p id={detailsId} hidden={!open}>More detail.</p>
