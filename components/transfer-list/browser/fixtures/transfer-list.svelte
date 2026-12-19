<script lang="ts">
  import { default as TransferList } from '@lostgradient/transfer-list/components/transfer-list/index.ts';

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
