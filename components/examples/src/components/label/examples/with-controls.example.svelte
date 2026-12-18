<script lang="ts" module>
  export const title = 'A label with its control';
  export const description =
    'A label sits above the control it names and shares its id: plain, required, optional, and disabled.';
</script>

<script lang="ts">
  import { Input, Label } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let prefix = $derived(mountIdPrefix ?? uid);
</script>

<div style="display: grid; gap: 1rem; max-inline-size: 20rem;">
  {#each [{ key: 'plain', text: 'Full name' }, { key: 'required', text: 'Email address', required: true, type: 'email' as const }, { key: 'optional', text: 'Nickname', optional: true }, { key: 'disabled', text: 'Account ID', disabled: true }] as field (field.key)}
    <div style="display: grid; gap: 0.375rem;">
      <Label
        for={`${prefix}-${field.key}`}
        required={field.required ?? false}
        optional={field.optional ?? false}
        disabled={field.disabled ?? false}>{field.text}</Label
      >
      <Input
        id={`${prefix}-${field.key}`}
        type={field.type ?? 'text'}
        value={field.disabled ? 'ACC-20418' : ''}
        disabled={field.disabled ?? false}
      />
    </div>
  {/each}
</div>
