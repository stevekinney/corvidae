<script lang="ts" module>
  export const title = 'Tone and appearance';
  export const description =
    'Every tone in the soft, solid and outline appearances; the icons are decorative, so the captions carry the names. Each tone is a group that wraps, so the matrix fits a phone.';
</script>

<script lang="ts">
  import Zap from '@lucide/svelte/icons/zap';
  import { FeaturedIcon, Grid, Stack } from '@lostgradient/cinder';

  const tones = ['accent', 'neutral', 'success', 'warning', 'danger'] as const;
  const appearances = ['soft', 'solid', 'outline'] as const;
</script>

<Stack gap="var(--cinder-space-5)">
  {#each tones as tone (tone)}
    <Stack gap="var(--cinder-space-2)">
      <strong>{tone}</strong>
      <Grid
        columns="repeat(auto-fit, minmax(min(100%, 10rem), max-content))"
        gap="var(--cinder-space-3) var(--cinder-space-6)"
      >
        {#each appearances as appearance (appearance)}
          <Stack direction="row" align="center" gap="var(--cinder-space-2)">
            <FeaturedIcon icon={Zap} {tone} {appearance} />
            <span>{tone} {appearance}</span>
          </Stack>
        {/each}
      </Grid>
    </Stack>
  {/each}
</Stack>
