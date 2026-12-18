<script lang="ts" module>
  export const title = 'All three values';
  export const description =
    'The switch with Light, System and Dark selected in turn: a sky track with a raised thumb on the left, a neutral track in the middle and a night track on the right.';
</script>

<script lang="ts">
  import { ThemeSwitch, type ThemeSwitchValue } from '@lostgradient/cinder';

  let light = $state<ThemeSwitchValue>('light');
  let system = $state<ThemeSwitchValue>('system');
  let dark = $state<ThemeSwitchValue>('dark');
</script>

<div class="example-preview-row">
  <div style="display: grid; gap: var(--cinder-space-1-5); justify-items: start;">
    <ThemeSwitch bind:value={light} label="Color theme, light" />
    <span style="font-size: var(--cinder-text-xs); color: var(--cinder-text-muted);">Light</span>
  </div>
  <div style="display: grid; gap: var(--cinder-space-1-5); justify-items: start;">
    <ThemeSwitch bind:value={system} label="Color theme, system" />
    <span style="font-size: var(--cinder-text-xs); color: var(--cinder-text-muted);">System</span>
  </div>
  <div style="display: grid; gap: var(--cinder-space-1-5); justify-items: start;">
    <ThemeSwitch bind:value={dark} label="Color theme, dark" />
    <span style="font-size: var(--cinder-text-xs); color: var(--cinder-text-muted);">Dark</span>
  </div>
</div>
