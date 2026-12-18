<script lang="ts" module>
  export const title = 'Accent tone for the select that names the target';
  export const description =
    'tone="accent" draws the value in the accent colour and weight, for the one select that says what its container is about to do, such as the agent a new chat is with. The Permissions select below it only sets an option and keeps the default tone.';
</script>

<script lang="ts">
  import { Select } from '@lostgradient/cinder';

  const agents = [
    { value: 'assistant', label: 'Assistant' },
    { value: 'tool-runner', label: 'Tool runner' },
  ];
  const permissions = [
    { value: 'asks', label: 'On changes asks' },
    { value: 'all', label: 'Allow all' },
  ];

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let agentId = $derived(`${mountIdPrefix ?? uid}-accent-agent`);
  let permissionId = $derived(`${mountIdPrefix ?? uid}-accent-permission`);

  let agent = $state('assistant');
  let permission = $state('asks');
</script>

<div
  style="display: flex; flex-direction: column; gap: var(--cinder-space-2); padding: var(--cinder-space-2) calc(var(--cinder-pad-control) + var(--cinder-space-2) + 1px); border: 1px solid var(--cinder-border); border-radius: var(--cinder-radius-lg); inline-size: 24rem; max-inline-size: 100%"
>
  <div>
    <Select
      id={agentId}
      label="Agent"
      labelVisible={false}
      presentation="listbox"
      variant="ghost"
      tone="accent"
      flush
      size="sm"
      options={agents}
      bind:value={agent}
    />
  </div>
  <div style="padding-block: var(--cinder-space-2); color: var(--cinder-text-muted)">
    Message Assistant…
  </div>
  <div>
    <Select
      id={permissionId}
      label="Permissions"
      labelVisible={false}
      presentation="listbox"
      variant="ghost"
      flush
      size="sm"
      valuePrefix="Permissions"
      options={permissions}
      bind:value={permission}
    />
  </div>
</div>
