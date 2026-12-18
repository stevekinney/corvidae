<script lang="ts" module>
  export const title = 'Reversible preview';
  export const description =
    'Preview each change, save once on completion, and restore the starting value on cancellation.';
</script>

<script lang="ts">
  import { Button, Slider } from '@lostgradient/cinder';

  let preview = $state(40);
  let saved = $state(40);
  let previous = $state<number | undefined>();
</script>

<div style="max-width: 24rem;">
  <Slider
    label="Volume"
    bind:value={preview}
    onValueCommit={(value) => {
      previous = saved;
      saved = value;
    }}
    onValueCancel={(initial) => {
      preview = initial;
    }}
  />
  <Button
    disabled={previous === undefined}
    onclick={() => {
      if (previous === undefined) return;
      saved = previous;
      preview = previous;
      previous = undefined;
    }}>Undo last change</Button
  >
  <p>Preview: {preview}. Saved: {saved}.</p>
  <p>Drag or use arrow keys to preview. Release to save. Press Escape to restore.</p>
</div>
