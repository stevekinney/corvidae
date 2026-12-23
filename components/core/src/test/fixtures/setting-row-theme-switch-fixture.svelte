<script lang="ts">
  import SettingRow from '@lostgradient/setting-row/components/setting-row/setting-row.svelte';
  import ThemeSwitch from '@lostgradient/theme-switch/components/theme-switch/theme-switch.svelte';

  let {
    error,
    describedBy,
  }: {
    /** The row's error, which the switch takes from the field around it. */
    error?: string;
    /** The switch's own description, which joins the row's. */
    describedBy?: string;
  } = $props();
</script>

<SettingRow
  id="theme"
  label="Theme"
  description="How the app looks."
  {...error === undefined ? {} : { error }}
>
  {#snippet control()}
    <ThemeSwitch id="theme" aria-describedby={describedBy} />
  {/snippet}
</SettingRow>
