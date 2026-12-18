<script lang="ts" module>
  export const title = 'Output format';
  export const description =
    'The format prop controls the emitted string syntax (hex, rgb, hsl, hwb, or oklch) for the bindable value.';
</script>

<script lang="ts">
  import { ColorPicker, type ColorPickerFormat, Select } from '@lostgradient/cinder';

  const formatOptions: { value: ColorPickerFormat; label: string }[] = [
    { value: 'hex', label: 'hex' },
    { value: 'rgb', label: 'rgb' },
    { value: 'hsl', label: 'hsl' },
    { value: 'hwb', label: 'hwb' },
    { value: 'oklch', label: 'oklch' },
  ];
  // The bound value starts in the syntax the select starts on, so what "Current" prints always
  // matches the select; a switch re-emits the value in the new syntax.
  let selectedFormat = $state<ColorPickerFormat>('hex');
  let current = $state('#22c55e');
</script>

<div style="display: grid; gap: var(--cinder-space-3); max-inline-size: 20rem;">
  <Select
    id="picker-format"
    bind:value={selectedFormat}
    options={formatOptions}
    label="Output format"
  />

  <ColorPicker bind:value={current} label="Accent color" format={selectedFormat} />
  <p style="font-size: var(--cinder-text-sm); color: var(--cinder-text-muted);">
    Current: {current}
  </p>
</div>
