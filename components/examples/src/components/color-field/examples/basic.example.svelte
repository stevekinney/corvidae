<script lang="ts" module>
  export const title = 'Basic color field';
  export const description =
    'An uncontrolled color field that accepts hex, rgb(), and hsl() strings and normalizes them to hex on commit.';
</script>

<script lang="ts">
  import { ColorField, FormField } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let fieldId = $derived(`${mountIdPrefix ?? uid}-field`);

  let committed = $state('');
</script>

<div style="display: grid; gap: var(--cinder-space-2); max-inline-size: 20rem;">
  <FormField id={fieldId} label="Brand color">
    <ColorField
      id={fieldId}
      value="#3b82f6"
      onValueChange={(value) => {
        committed = value;
      }}
    />
  </FormField>
  {#if committed}
    <p style="font-size: var(--cinder-text-xs); color: var(--cinder-text-muted);">
      Committed: {committed}
    </p>
  {/if}
</div>
