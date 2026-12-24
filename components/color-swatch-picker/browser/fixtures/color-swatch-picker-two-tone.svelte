<script lang="ts">
  import { default as ColorSwatchPicker } from '@lostgradient/color-swatch-picker/components/color-swatch-picker/index.ts';

  const themes = [
    { value: 'mono', name: 'Mono', color: '#000000', secondaryColor: '#ffffff' },
    { value: 'ocean', name: 'Ocean', color: '#ffffff', secondaryColor: '#1d4ed8' },
    { value: 'haze', name: 'Haze', color: '#ffffff', secondaryColor: '#1d4ed866' },
    { value: 'paper', name: 'Paper', color: '#ffffff' },
  ];
</script>

<div class="two-tone">
  {#each ['circle', 'square'] as const as shape (shape)}
    {#each ['xs', 'md', 'xl'] as const as size (size)}
      <ColorSwatchPicker
        colors={themes}
        value="mono"
        {shape}
        {size}
        label={`Theme, ${shape} ${size}`}
      />
    {/each}
  {/each}
</div>

<style>
  .two-tone {
    display: grid;
    gap: var(--cinder-space-4);
  }
</style>
