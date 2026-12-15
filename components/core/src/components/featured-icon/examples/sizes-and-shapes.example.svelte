<script lang="ts" module>
  export const title = 'Sizes and shapes';
  export const description = 'Four sizes, as a rounded square and as a circle.';
</script>

<script lang="ts">
  import Star from '@lucide/svelte/icons/star';
  import { FeaturedIcon, Stack } from '@lostgradient/cinder';

  const sizes = ['sm', 'md', 'lg', 'xl'] as const;
  const shapes = ['square', 'circle'] as const;
</script>

<Stack gap="var(--cinder-space-6)">
  {#each shapes as shape (shape)}
    <Stack direction="row" align="center" gap="var(--cinder-space-4)">
      {#each sizes as size (size)}
        <FeaturedIcon icon={Star} {shape} {size} appearance="solid" />
      {/each}
    </Stack>
  {/each}
</Stack>
