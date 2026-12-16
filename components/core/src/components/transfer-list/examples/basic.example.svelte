<script lang="ts" module>
  export const title = 'Permission assignment';
  export const description =
    'Choose permissions from one compact list with visible selection state.';
</script>

<script lang="ts">
  import { TransferList } from '@lostgradient/cinder';

  const items = [
    { id: 'read', label: 'Read' },
    { id: 'write', label: 'Write' },
    { id: 'deploy', label: 'Deploy' },
    { id: 'billing', label: 'Billing', disabled: true },
  ];

  let value = $state(['read']);
</script>

<div style="display: grid; gap: var(--cinder-space-3);">
  <TransferList
    {items}
    bind:value
    leftLabel="Available permissions"
    rightLabel="Granted permissions"
  />

  <p style="margin: 0;">Granted: {value.join(', ') || 'None'}</p>
</div>
