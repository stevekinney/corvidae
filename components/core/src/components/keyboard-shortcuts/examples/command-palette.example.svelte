<script lang="ts" module>
  export const title = 'Command palette shortcuts reference';
  export const description =
    'A grouped shortcut reference panel suitable for embedding in a modal or sheet. "mod" draws the platform modifier (⌘ on a Mac, Ctrl elsewhere) and "left" draws an arrow, each with its spoken label derived.';
</script>

<script lang="ts">
  import { KeyboardShortcuts } from '@lostgradient/cinder';
</script>

<div style="max-width: 28rem;">
  <KeyboardShortcuts
    heading="Keyboard Shortcuts"
    groups={[
      {
        label: 'General',
        shortcuts: [
          { action: 'Open command palette', keys: ['mod', 'K'] },
          { action: 'Search', keys: ['mod', 'F'] },
          { action: 'Go back', keys: ['Alt', 'left'] },
        ],
      },
      {
        label: 'Editing',
        shortcuts: [
          { action: 'Save', keys: ['mod', 'S'] },
          { action: 'Undo', keys: ['mod', 'Z'] },
          { action: 'Redo', keys: ['mod', 'Shift', 'Z'] },
        ],
      },
    ]}
  />
</div>
