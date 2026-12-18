<script lang="ts" module>
  export const title = 'Description, error, disabled, sizes and an unset value';
  export const description =
    'A description and an error sit under the field like any other, a disabled field rejects interaction, size="sm" and size="lg" follow the control scale, and a value of null shows the placeholder.';
</script>

<script lang="ts">
  import { DurationField } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  const prefix = $derived(mountIdPrefix ?? uid);

  let described = $state<number | null>(30_000);
  let invalid = $state<number | null>(250);
  let unset = $state<number | null>(null);
</script>

<div style="display: grid; gap: var(--cinder-space-4); max-inline-size: 22rem;">
  <DurationField
    id="{prefix}-described"
    label="Lease length"
    description="How long a worker holds a job before it is offered again."
    bind:value={described}
  />
  <DurationField
    id="{prefix}-invalid"
    label="Retry delay"
    error="Use at least 1 second."
    bind:value={invalid}
  />
  <DurationField id="{prefix}-disabled" label="Archive after" value={7_200_000} disabled />
  <DurationField id="{prefix}-small" label="Small" size="sm" value={1000} />
  <DurationField id="{prefix}-large" label="Large" size="lg" value={1000} />
  <DurationField id="{prefix}-unset" label="Limit" placeholder="Not set" bind:value={unset} />
</div>
