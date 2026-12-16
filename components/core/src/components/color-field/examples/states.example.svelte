<script lang="ts" module>
  export const title = 'Disabled and readonly states';
  export const description =
    'A disabled color field rejects all interaction; a readonly field displays the value but blocks editing.';
</script>

<script lang="ts">
  import { ColorField, FormField } from '@lostgradient/cinder';
</script>

<div style="display: grid; gap: var(--cinder-space-4); max-inline-size: 20rem;">
  <FormField id="color-field-disabled" label="Disabled" disabled>
    <ColorField id="color-field-disabled" value="#ef4444" disabled />
  </FormField>

  <FormField id="color-field-readonly" label="Read-only">
    <ColorField id="color-field-readonly" value="#22c55e" readonly />
  </FormField>
</div>
