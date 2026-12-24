<script lang="ts" module>
  export const title = 'Theme picker';
  export const description =
    'Two-tone swatches for light and dark theme pairs, each identified by its own `value`.';
</script>

<script lang="ts">
  import { ColorSwatchPicker } from '@lostgradient/cinder';

  const themes = [
    { value: 'mono', name: 'Mono', color: '#ffffff', secondaryColor: '#000000' },
    { value: 'ocean', name: 'Ocean', color: '#ffffff', secondaryColor: '#1d4ed8' },
    { value: 'ember', name: 'Ember', color: '#fff7ed', secondaryColor: '#9a3412' },
  ];

  let theme = $state('mono');
</script>

<ColorSwatchPicker colors={themes} bind:value={theme} label="Theme" labelVisible />
