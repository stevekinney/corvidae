<script lang="ts" module>
  export const title = 'XyPad';
  export const description =
    'Adjust two independently named numeric axes using a pad and accessible sliders.';
</script>

<script lang="ts">
  import { XyPad } from '@lostgradient/cinder';
  let value = $state({ x: 0, y: 0 });
</script>

<XyPad
  label="Position"
  x={{ label: 'Horizontal', min: -1, max: 1, step: 0 }}
  y={{ label: 'Vertical', min: -1, max: 1, step: 0 }}
  bind:value
/>
