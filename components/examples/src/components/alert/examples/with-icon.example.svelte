<script lang="ts" module>
  export const title = 'Alert with a custom icon';
  export const description =
    'A custom icon replaces the tone’s own glyph when the glyph itself carries meaning, here a rocket for a deployment. Pick an icon that is not a second status mark: a check on a success alert would draw one tone with two different checks.';
</script>

<script lang="ts">
  import { Alert } from '@lostgradient/cinder';
  import Rocket from '@lucide/svelte/icons/rocket';
</script>

<Alert variant="success">
  {#snippet icon()}
    <Rocket size={16} aria-hidden="true" />
  {/snippet}
  Deployment complete — all systems nominal.
</Alert>
