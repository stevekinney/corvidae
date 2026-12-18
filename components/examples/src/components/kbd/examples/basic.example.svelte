<script lang="ts" module>
  export const title = 'Basic kbd';
  export const description =
    'Single keys and key chords styled like physical keyboard keys. A symbol key such as ⌘ carries a spoken label so a screen reader says "Command", and the chord joins its keys with a decorative plus. Both sizes are shown, each captioned.';
</script>

<script lang="ts">
  import { Kbd, Text } from '@lostgradient/cinder';
</script>

<div class="example-preview-row" style="align-items: center;">
  <span style="display: inline-flex; gap: 0.25rem; align-items: center;">
    Press <Kbd label="⌘" spokenLabel="Command" /><span aria-hidden="true">+</span><Kbd label="K" /> to
    open the command palette
  </span>

  <span style="display: inline-flex; gap: 0.5rem; align-items: center;">
    <Kbd label="Esc" />
    <Text variant="caption">size="md" (the default)</Text>
  </span>

  <span style="display: inline-flex; gap: 0.5rem; align-items: center;">
    <span style="display: inline-flex; gap: 0.25rem; align-items: center;">
      <Kbd size="sm" label="Shift" /><span aria-hidden="true">+</span><Kbd size="sm" label="Tab" />
    </span>
    <Text variant="caption">size="sm"</Text>
  </span>
</div>
