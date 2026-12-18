<script lang="ts" module>
  export const title = 'Empty shortcut with its own label';
  export const description =
    'A shortcut that has not been set yet invites a click to record one. Each field keeps its own visible label, so a page with several shortcut fields can tell them apart. Hide a label only where the control sits next to visible text that already names it.';
</script>

<script lang="ts">
  import { ShortcutField } from '@lostgradient/cinder';
</script>

<ShortcutField id="toolbar-shortcut" label="Toolbar shortcut" value={[]} />
