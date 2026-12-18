<script lang="ts" module>
  export const title = 'Switch in a row that already names it';
  export const description =
    'labelVisible={false} removes the text beside the switch while keeping it as the accessible name. Use it only where the row already shows the same words, as these rows do; a bare switch with no visible text nearby cannot be told apart from its neighbour.';
</script>

<script lang="ts">
  import { Toggle } from '@lostgradient/cinder';

  let wordWrap = $state(true);
  let minimap = $state(false);
</script>

<div style="display: grid; gap: 0.75rem; max-inline-size: 20rem;">
  <div style="display: flex; align-items: center; justify-content: space-between; gap: 1rem;">
    <span>Word wrap</span>
    <Toggle id="opt-wrap" bind:checked={wordWrap} label="Word wrap" labelVisible={false} />
  </div>
  <div style="display: flex; align-items: center; justify-content: space-between; gap: 1rem;">
    <span>Minimap</span>
    <Toggle id="opt-minimap" bind:checked={minimap} label="Minimap" labelVisible={false} />
  </div>
</div>
