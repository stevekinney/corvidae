<script lang="ts" module>
  export const title = 'Controlled with bind:open';
  export const description = 'An external control drives open state via two-way binding.';
</script>

<script lang="ts">
  import { Button, Collapsible, Stack } from '@lostgradient/cinder';

  let open = $state(false);
</script>

<Stack gap="var(--cinder-space-4)" align="start">
  <Button variant="secondary" onclick={() => (open = !open)}>
    {open ? 'Hide' : 'Show'} from outside
  </Button>

  <Collapsible lazy bind:open trigger="Controlled panel" style="align-self: stretch;">
    <p>This panel's open state is shared with the external button above.</p>
  </Collapsible>
</Stack>
