<script lang="ts" module>
  export const title = 'Shortcut field';
  export const description =
    'Capture a keyboard shortcut in an accessible field. The label renders as visible text by default.';
</script>

<script lang="ts">
  import { ShortcutField } from '@lostgradient/cinder';
</script>

<ShortcutField label="Open command palette" value={['Meta', 'K']} />
