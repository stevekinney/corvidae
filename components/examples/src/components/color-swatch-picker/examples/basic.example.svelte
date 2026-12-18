<script lang="ts" module>
  export const title = 'Basic color swatch picker';
  export const description = 'Keyboard-navigable preset palette constrained to brand colors.';
</script>

<script lang="ts">
  import { ColorSwatchPicker } from '@lostgradient/cinder';

  const palette = [
    { color: '#ef4444', name: 'Red' },
    { color: '#f97316', name: 'Orange' },
    { color: '#eab308', name: 'Yellow' },
    { color: '#22c55e', name: 'Green' },
    { color: '#3b82f6', name: 'Blue' },
    { color: '#8b5cf6', name: 'Violet' },
  ];

  let selected = $state('#3b82f6');
</script>

<ColorSwatchPicker
  colors={palette}
  value={selected}
  label="Accent color"
  labelVisible
  onValueChange={(color) => (selected = color)}
/>
<p
  style="margin-block-start: var(--cinder-space-2); font-size: var(--cinder-text-sm); color: var(--cinder-text-muted);"
>
  Selected: {selected}
</p>
