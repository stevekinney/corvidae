<script lang="ts">
  import { Slider } from '@lostgradient/cinder';

  let preview = $state(40);
  let saved = $state(40);
</script>

<div style="max-width: 24rem;">
  <Slider
    label="Volume"
    bind:value={preview}
    onValueCommit={(value) => {
      saved = value;
    }}
    onValueCancel={(initial) => {
      preview = initial;
    }}
  />
  <p>Preview: {preview}. Saved: {saved}.</p>
  <p>Drag or use arrow keys to preview. Release to save; press Escape to restore.</p>
</div>
