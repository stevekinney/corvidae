<script lang="ts">
  import {
    default as ThemeSwitch,
    type ThemeSwitchValue,
  } from '@lostgradient/theme-switch/components/theme-switch/index.ts';

  let value = $state<ThemeSwitchValue>('system');
</script>

<ThemeSwitch bind:value label="Color theme" />
