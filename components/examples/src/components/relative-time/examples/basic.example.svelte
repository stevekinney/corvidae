<script lang="ts" module>
  export const title = 'RelativeTime';
  export const description =
    'Displays a localized label for a timestamp relative to the current time, with the full dated reading in its tooltip. Set inSentence when the label sits mid-sentence, so a day word reads "yesterday" and not "Yesterday".';
</script>

<script lang="ts">
  import { RelativeTime } from '@lostgradient/cinder';
  import { onMount } from 'svelte';

  // Read the clock in the browser, so the label is relative to the reader's now and the
  // server-rendered page never records the time it was built.
  let yesterday = $state<Date>();
  onMount(() => {
    yesterday = new Date(Date.now() - 86_400_000);
  });
</script>

<p>
  Last deployed
  {#if yesterday !== undefined}
    <RelativeTime date={yesterday} tick={false} inSentence />
  {/if}
</p>
