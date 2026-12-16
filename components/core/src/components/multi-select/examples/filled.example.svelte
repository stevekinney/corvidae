<script lang="ts" module>
  export const title = 'Filled appearance';
  export const description =
    'A filled trigger gives a multi-select the same inset, 48px comfortable-field treatment as Input.';
</script>

<script lang="ts">
  import { MultiSelect } from '@lostgradient/cinder';

  const channels = [
    { id: 'email', label: 'Email' },
    { id: 'webhook', label: 'Webhook' },
  ];

  let selected = $state(['email']);
</script>

<MultiSelect
  id="channels"
  label="Notification channels"
  items={channels}
  appearance="filled"
  bind:selectedIds={selected}
/>
