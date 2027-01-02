<script lang="ts" module>
  export const title = 'Knob';
  export const description = 'Adjust one numeric value using a rotary dial.';
</script>

<script lang="ts">
  import { Knob } from '@lostgradient/cinder';
  let value = $state(43);
</script>

<Knob label="Mix" min={0} max={100} bind:value />
