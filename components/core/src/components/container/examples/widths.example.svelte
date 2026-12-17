<script lang="ts" module>
  export const title = 'Named width scale';
  export const description =
    'narrow, wide, and full bracket the default content width for different layouts. wide and full look the same in a viewport narrower than 90rem, where both fill it.';
</script>

<script lang="ts">
  import { Container } from '@lostgradient/cinder';

  const widths = [
    { width: 'narrow', limit: '40rem' },
    { width: 'wide', limit: '90rem' },
    { width: 'full', limit: 'no limit' },
  ] as const;

  // The frame's own measured width, so the three bars differ in words where a viewport narrower
  // than 90rem draws `wide` and `full` the same.
  let measured = $state<Record<string, number>>({});
</script>

<div style="display: grid; gap: var(--cinder-space-4);">
  {#each widths as { width, limit } (width)}
    <Container maxWidth={width}>
      <div
        bind:clientWidth={null, (value) => (measured[width] = value ?? 0)}
        style="padding: var(--cinder-space-4); border: var(--cinder-border-width) solid var(--cinder-border); border-radius: var(--cinder-radius-md); background: var(--cinder-surface-inset); color: var(--cinder-text-default); font-size: var(--cinder-text-sm); font-weight: var(--cinder-font-medium);"
      >
        maxWidth="{width}" ({limit}), drawn {Math.round(measured[width] ?? 0)}px wide here
      </div>
    </Container>
  {/each}
</div>
