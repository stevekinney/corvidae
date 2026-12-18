<script lang="ts" module>
  export const title = 'Open details trigger';
  export const description =
    'A trigger that starts open, so the turned chevron and the region it controls are both on screen.';
</script>

<script lang="ts">
  import { DisclosureTrigger } from '@lostgradient/cinder';

  const detailsId = $props.id();
  let open = $state(true);
</script>

<DisclosureTrigger {open} controls={detailsId} onclick={() => (open = !open)}
  >Details</DisclosureTrigger
>
<p id={detailsId} hidden={!open}>The sync ran 14 jobs, and every one finished.</p>
