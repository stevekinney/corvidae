<script lang="ts" module>
  export const title = 'Tones and sizes';
  export const description =
    'Each tone in the medium and small sizes; only the badge is tinted, so the pill stays a light surface.';
</script>

<script lang="ts">
  import { BadgeGroup, Stack } from '@lostgradient/cinder';

  const tones = ['accent', 'neutral', 'success', 'warning', 'danger'] as const;
  const sizes = ['md', 'sm'] as const;
</script>

<Stack align="start" gap="var(--cinder-space-3)">
  {#each sizes as size (size)}
    {#each tones as tone (tone)}
      <BadgeGroup
        badge={tone}
        message={`${tone.charAt(0).toUpperCase()}${tone.slice(1)} badge, ${size}`}
        {tone}
        {size}
        href="#tones"
      />
    {/each}
  {/each}
</Stack>
