<script lang="ts">
  import Knob from '../knob/knob.svelte';
  import XyPad from '../xy-pad/xy-pad.svelte';
  let knob = $state(0.5);
  let point = $state({ x: 0.5, y: 0.5 });
</script>

<Knob label="Bound dial" min={0} max={1} step={0} bind:value={knob} />
<output aria-label="Dial value">{knob}</output>
<XyPad
  label="Bound pad"
  x={{ label: 'Horizontal', min: 0, max: 1, step: 0 }}
  y={{ label: 'Vertical', min: 0, max: 1, step: 0 }}
  bind:value={point}
/>
<output aria-label="Pad value">{JSON.stringify(point)}</output>
