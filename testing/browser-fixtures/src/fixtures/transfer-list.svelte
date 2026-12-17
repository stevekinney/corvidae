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

<TransferList {items} bind:value label="Available permissions" />

<p>Granted: {value.join(', ') || 'None'}</p>
