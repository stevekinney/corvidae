<script lang="ts">
  import { default as Knob } from '@lostgradient/slider/components/knob/index.ts';
  import { default as Slider } from '@lostgradient/slider/components/slider/index.ts';
</script>

{#snippet wave()}
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
  >
    <path d="M1 8q3.5-8 7 0t7 0" />
  </svg>
{/snippet}

<div class="slider-control-options">
  <!-- A pale accent: the ring takes its color from the ring token, so it stays visible. -->
  <div class="slider-control-options__pale">
    <Knob label="Mix" value={65} />
  </div>
  <Slider
    label="Station"
    min={88}
    max={108}
    step={0.1}
    value={97.5}
    unit="MHz"
    rangeVisible={false}
  />
  <Slider
    label="Dial"
    min={0}
    max={50}
    step={0.5}
    value={18.5}
    ticks={[10, 26, 42]}
    snapToTicks={false}
  />
  <div class="slider-control-options__row">
    <Knob label="Tone" value={45} icon={wave} labelVisible={false} />
    <Knob label="Drive" value={30} icon={wave} />
    <Knob label="Delay" value={20} icon={wave} labelVisible={false} disabled />
  </div>
</div>

<style>
  .slider-control-options {
    display: grid;
    gap: var(--cinder-space-6);
    max-inline-size: var(--cinder-content-width-narrow);
  }

  .slider-control-options__pale {
    --cinder-accent-solid: var(--cinder-accent-soft-background);
  }

  .slider-control-options__row {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--cinder-space-4);
  }
</style>
