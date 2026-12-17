<script lang="ts">
  import { ThemeSwitch, type ThemeSwitchValue } from '@lostgradient/cinder';

  let value = $state<ThemeSwitchValue>('system');
</script>

<ThemeSwitch bind:value label="Color theme" />
