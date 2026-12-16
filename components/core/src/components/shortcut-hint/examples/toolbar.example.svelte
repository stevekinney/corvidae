<script lang="ts" module>
  export const title = 'Toolbar shortcut hints';
  export const description =
    'Inline shortcut hints in a compact toolbar, keys positioned after the label.';
</script>

<script lang="ts">
  import { ShortcutHint } from '@lostgradient/cinder';
</script>

<div
  style="display: flex; column-gap: var(--cinder-space-6); row-gap: var(--cinder-space-2); align-items: center; flex-wrap: wrap;"
>
  <ShortcutHint keys={['Ctrl', 'S']}>Save</ShortcutHint>
  <ShortcutHint keys={['Ctrl', 'Z']}>Undo</ShortcutHint>
  <ShortcutHint keys={['Escape']}>Cancel</ShortcutHint>
  <ShortcutHint keys={['Space']} keysLabel="Space bar">Play</ShortcutHint>
</div>
