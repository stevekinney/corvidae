<script lang="ts" module>
  export const title = 'Empty, invalid, disabled and bounded';
  export const description =
    'An empty field shows its format, an invalid one keeps its message under the field, a disabled one rejects interaction, and min and max keep both the typed value and the calendar inside the allowed dates.';
</script>

<script lang="ts">
  import { DatePicker } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  const prefix = $derived(mountIdPrefix ?? uid);

  let empty = $state<string | undefined>(undefined);
  let invalid = $state<string | undefined>('2026-02-30');
  let bounded = $state<string | undefined>('2026-06-15');
</script>

<div style="display: grid; gap: var(--cinder-space-4); max-inline-size: 22rem;">
  <DatePicker id="{prefix}-empty" bind:value={empty} label="Start date" />
  <DatePicker
    id="{prefix}-invalid"
    bind:value={invalid}
    label="Launch date"
    error="Choose a date that exists."
  />
  <DatePicker id="{prefix}-disabled" value="2026-06-29" label="Archived on" disabled />
  <DatePicker
    id="{prefix}-bounded"
    bind:value={bounded}
    label="Review date"
    description="Choose a date in June 2026."
    min="2026-06-01"
    max="2026-06-30"
  />
</div>
