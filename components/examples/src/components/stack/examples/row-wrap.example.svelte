<script lang="ts" module>
  export const title = 'A wrapping row';
  export const description =
    'direction="row" lays items along the inline axis, and wrap lets them continue on the next line when the row runs out of room, so nothing overflows on a phone.';
</script>

<script lang="ts">
  import { Badge, Stack } from '@lostgradient/cinder';

  const topics = ['Design systems', 'Accessibility', 'Performance', 'Testing', 'Release notes'];
</script>

<Stack direction="row" wrap gap="var(--cinder-space-2)">
  {#each topics as topic (topic)}
    <Badge>{topic}</Badge>
  {/each}
</Stack>
