<script lang="ts" module>
  export const title = 'Disabled theme switch';
  export const description =
    'A disabled switch keeps its selection and ignores the pointer and the keyboard.';
</script>

<script lang="ts">
  import { ThemeSwitch } from '@lostgradient/cinder';
</script>

<div style="display: grid; gap: var(--cinder-space-1-5); justify-items: start;">
  <ThemeSwitch value="dark" label="Color theme" disabled />
  <span style="font-size: var(--cinder-text-xs); color: var(--cinder-text-muted);">
    Dark, locked by your administrator
  </span>
</div>
