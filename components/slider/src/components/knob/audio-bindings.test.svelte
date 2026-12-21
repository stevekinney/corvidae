<script lang="ts">
  import Knob from './knob.svelte';
  import XyPad from '../xy-pad/xy-pad.svelte';

  let knob = $state(0);
  let position = $state({ x: 0, y: 5 });
</script>

<Knob label="Knob" min={-10} max={10} bind:value={knob} />
<XyPad
  label="Pad"
  x={{ label: 'X', min: -10, max: 10 }}
  y={{ label: 'Y', min: 0, max: 10 }}
  bind:value={position}
/>
<output data-testid="values">{knob},{position.x},{position.y}</output>
<button
  onclick={() => {
    knob = -3;
    position = { x: -2, y: 7 };
  }}>Set values</button
>
