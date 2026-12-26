<script lang="ts" module>
  export const title = 'Basic tooltip';
  export const description = 'Hover or focus the trigger to show the tooltip text.';
</script>

<script lang="ts">
  import { Button, Tooltip } from '@lostgradient/cinder';
</script>

<Tooltip text="This is a helpful explanation." closeOnPress={false}>
  <Button variant="secondary">Hover me</Button>
</Tooltip>
