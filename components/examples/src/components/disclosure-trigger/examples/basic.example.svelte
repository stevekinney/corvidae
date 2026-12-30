<script lang="ts" module>
  export const title = 'Reveal details';
  export const description =
    'Give the trigger its region and it draws a `<details>`, which opens with no script.';
</script>

<script lang="ts">
  import { DisclosureTrigger } from '@lostgradient/cinder';

  let open = $state(false);
</script>

<DisclosureTrigger bind:open>
  Details
  {#snippet region()}
    <p>The next sync is scheduled for 09:00.</p>
  {/snippet}
</DisclosureTrigger>
