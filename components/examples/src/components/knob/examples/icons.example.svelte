<script lang="ts" module>
  export const title = 'Knobs identified by icons';
  export const description =
    'A row of knobs named by picture. `label` stays the accessible name when its text is hidden.';
</script>

<script lang="ts">
  import { Knob } from '@lostgradient/cinder';
  import AudioWaveform from '@lucide/svelte/icons/audio-waveform';
  import Timer from '@lucide/svelte/icons/timer';
  import Volume2 from '@lucide/svelte/icons/volume-2';

  let volume = $state(60);
  let tone = $state(45);
</script>

<div style="display: flex; flex-wrap: wrap; gap: var(--cinder-space-6);">
  <Knob label="Volume" labelVisible={false} bind:value={volume}>
    {#snippet icon()}<Volume2 size={16} />{/snippet}
  </Knob>
  <Knob label="Tone" labelVisible={false} bind:value={tone}>
    {#snippet icon()}<AudioWaveform size={16} />{/snippet}
  </Knob>
  <Knob label="Delay" labelVisible={false} value={20} disabled>
    {#snippet icon()}<Timer size={16} />{/snippet}
  </Knob>
</div>
