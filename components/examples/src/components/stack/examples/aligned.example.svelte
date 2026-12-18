<script lang="ts" module>
  export const title = 'Aligned and distributed';
  export const description =
    'align places items across the stack and justify distributes them along it: a title at the start and its action at the end, both centred on the same line.';
</script>

<script lang="ts">
  import { Button, Stack } from '@lostgradient/cinder';
</script>

<Stack direction="row" align="center" justify="between" gap="var(--cinder-space-3)">
  <strong>Account settings</strong>
  <Button variant="secondary" size="sm">Edit</Button>
</Stack>
