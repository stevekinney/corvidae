<script lang="ts">
  import { default as Knob } from '@lostgradient/slider/components/knob/index.ts';
</script>

<div class="slider-control-options">
  <!-- A pale accent: the ring takes its color from the ring token, so it stays visible. -->
  <div style="--cinder-accent-solid: #ffe08a">
    <Knob label="Mix" value={65} />
  </div>
</div>

<style>
  .slider-control-options {
    display: grid;
    gap: var(--cinder-space-6);
    max-width: 24rem;
  }
</style>
