<script lang="ts" module>
  export const title = 'State-aware trigger label';
  export const description =
    'A snippet trigger receives { open, disabled } so the label can react to state. This one starts open, so the panel and the "Hide" label show; open seeds the state when there is no bind:open.';
</script>

<script lang="ts">
  import { Collapsible } from '@lostgradient/cinder';
</script>

<Collapsible lazy open>
  {#snippet trigger({ open })}
    {open ? 'Hide advanced options' : 'Show advanced options'}
  {/snippet}
  <p>Advanced configuration lives here.</p>
</Collapsible>
