<script lang="ts" module>
  export const title = 'Reveal details';
  export const description = 'Use the trigger to reveal a related region.';
</script>

<script lang="ts">
  import { DisclosureTrigger } from '@lostgradient/cinder';

  const detailsId = $props.id();
  let open = $state(false);
</script>

<DisclosureTrigger {open} controls={detailsId} onclick={() => (open = !open)}>
  Details
</DisclosureTrigger>
<p id={detailsId} hidden={!open}>The next sync is scheduled for 09:00.</p>
