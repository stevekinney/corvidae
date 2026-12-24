<script lang="ts">
  import ColorSwatchPicker from './color-swatch-picker.svelte';
  import type { ColorSwatch } from './color-swatch-picker.types.ts';

  let { colors }: { colors: ColorSwatch[] } = $props();
  let value = $state('');
</script>

<ColorSwatchPicker {colors} bind:value label="Theme" />
<output data-testid="bound">{value}</output>
