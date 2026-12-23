<script lang="ts" module>
  export const title = 'Theme that did not save';
  export const description =
    'When a choice can’t be saved, set `error` on the setting row. The switch takes the danger edge and is announced with the message.';
</script>

<script lang="ts">
  import { SettingRow, ThemeSwitch } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let themeId = $derived(`${mountIdPrefix ?? uid}-theme`);
</script>

<div style="max-inline-size: 44rem;">
  <SettingRow id={themeId} label="Color theme" error="Your theme wasn’t saved. Try again.">
    {#snippet control()}
      <ThemeSwitch id={themeId} value="dark" label="Color theme" />
    {/snippet}
  </SettingRow>
</div>
