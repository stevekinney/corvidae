<script lang="ts" module>
  export const title = 'Position slider';
  export const description =
    'A tuner picks a position, not an amount, so the track is left unfilled with `rangeVisible={false}`.';
</script>

<script lang="ts">
  import { Slider } from '@lostgradient/cinder';
  let value = $state(97.5);
</script>

<div style="max-width: 24rem;">
  <Slider
    label="Station"
    min={88}
    max={108}
    step={0.1}
    unit="MHz"
    rangeVisible={false}
    bind:value
  />
</div>
