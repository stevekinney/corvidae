<script lang="ts" module>
  export const title = 'Output format';
  export const description =
    'The format prop controls the emitted string syntax (hex, rgb, hsl, hwb, or oklch). The selected output format is always implicitly accepted on input too, regardless of what the formats prop lists.';
</script>

<script lang="ts">
  import { ColorField, type ColorFieldOutputFormat, FormField, Select } from '@lostgradient/cinder';

  const formatOptions: { value: ColorFieldOutputFormat; label: string }[] = [
    { value: 'hex', label: 'hex' },
    { value: 'rgb', label: 'rgb' },
    { value: 'hsl', label: 'hsl' },
    { value: 'hwb', label: 'hwb' },
    { value: 'oklch', label: 'oklch' },
  ];
  let selectedFormat = $state<ColorFieldOutputFormat>('oklch');
  let committed = $state('');
</script>

<div style="display: grid; gap: var(--cinder-space-4); max-inline-size: 20rem;">
  <Select
    id="color-field-output-format-select"
    bind:value={selectedFormat}
    options={formatOptions}
    label="Output format"
  />

  <FormField id="color-field-output-format" label="Brand color">
    <ColorField
      id="color-field-output-format"
      value="#3b82f6"
      format={selectedFormat}
      onValueChange={(value) => {
        committed = value;
      }}
    />
  </FormField>
  {#if committed}
    <p style="font-size: var(--cinder-text-xs); color: var(--cinder-text-muted);">
      Committed: {committed}
    </p>
  {/if}
</div>
