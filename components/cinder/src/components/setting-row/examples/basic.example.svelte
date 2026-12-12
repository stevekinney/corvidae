<script lang="ts" module>
  export const title = 'Settings row';
  export const description = 'Compose a labelled setting control with guidance.';
</script>

<script lang="ts">
  import { Input, SettingRow } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let displayNameId = $derived(`${mountIdPrefix ?? uid}-display-name`);
</script>

<SettingRow id={displayNameId} label="Display name" description="Shown to collaborators.">
  {#snippet control()}
    <Input id={displayNameId} value="" placeholder="Ada Lovelace">
      {#snippet leading()}{/snippet}
      {#snippet trailing()}{/snippet}
    </Input>
  {/snippet}
</SettingRow>
