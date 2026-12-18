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

<!-- The same 44rem column as the other example, so every row's control starts on one edge. -->
<div style="max-inline-size: 44rem;">
  <SettingRow
    id={displayNameId}
    label="Display name"
    description="Shown to collaborators."
    controlAlign="stretch"
  >
    {#snippet control()}
      <Input id={displayNameId} value="" placeholder="e.g. Ada Lovelace" />
    {/snippet}
  </SettingRow>
</div>
