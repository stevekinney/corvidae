<script lang="ts" module>
  export const title = 'Tone and appearance';
  export const description =
    'Every tone in the soft, solid and outline appearances; the icons are decorative, so the captions carry the names.';
</script>

<script lang="ts">
  import Zap from '@lucide/svelte/icons/zap';
  import { FeaturedIcon, Grid, Stack } from '@lostgradient/cinder';

  const tones = ['accent', 'neutral', 'success', 'warning', 'danger'] as const;
  const appearances = ['soft', 'solid', 'outline'] as const;
</script>

<Grid columns="auto repeat(3, auto)" gap="var(--cinder-space-4) var(--cinder-space-8)">
  <span></span>
  {#each appearances as appearance (appearance)}
    <strong>{appearance}</strong>
  {/each}
  {#each tones as tone (tone)}
    <strong>{tone}</strong>
    {#each appearances as appearance (appearance)}
      <Stack direction="row" align="center" gap="var(--cinder-space-2)">
        <FeaturedIcon icon={Zap} {tone} {appearance} />
        <span>{tone} {appearance}</span>
      </Stack>
    {/each}
  {/each}
</Grid>
