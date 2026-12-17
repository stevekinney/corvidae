<script lang="ts" module>
  export const title = 'Microphone permission gate';
  export const description =
    'Shows the capability gate in each state for a microphone permission request. A denied gate explains how to get access back without being told to, and a loading gate shows a spinner.';
</script>

<script lang="ts">
  import { Button, CapabilityGate, type CapabilityGateState } from '@lostgradient/cinder';

  let capabilityState = $state<CapabilityGateState>('permission-needed');
  const needsAction = $derived(capabilityState === 'permission-needed');

  const states: CapabilityGateState[] = [
    'supported',
    'unsupported',
    'permission-needed',
    'permission-denied',
    'loading',
    'unavailable',
  ];

  // A per-mount prefix, so the page can show this example twice without repeating an id.
  const uid = $props.id();
</script>

<div style="display: flex; flex-direction: column; gap: 1rem;">
  {#if needsAction}
    <CapabilityGate feature="Microphone" state={capabilityState}>
      Microphone access is needed for voice input. Your audio is never stored or shared.

      {#snippet actions()}
        <Button
          size="sm"
          variant="primary"
          label="Allow microphone"
          onclick={() => {
            capabilityState = 'supported';
          }}
        />
        <Button
          size="sm"
          variant="secondary"
          label="Use text instead"
          onclick={() => {
            capabilityState = 'unsupported';
          }}
        />
      {/snippet}
    </CapabilityGate>
  {:else}
    <CapabilityGate feature="Microphone" state={capabilityState} />
  {/if}

  <!-- The preview picker is documentation, not part of the gate: a rule and a caption set it apart. -->
  <span
    id="{uid}-microphone-state-label"
    style="font-size: 0.875rem; color: var(--cinder-text-muted); padding-block-start: var(--cinder-space-3); border-block-start: var(--cinder-border-width) solid var(--cinder-border);"
  >
    Preview the Microphone gate in each state
  </span>
  <div
    role="group"
    aria-labelledby="{uid}-microphone-state-label"
    style="display: flex; gap: 0.5rem; flex-wrap: wrap;"
  >
    {#each states as s (s)}
      <Button
        size="sm"
        variant={capabilityState === s ? 'primary' : 'secondary'}
        aria-pressed={capabilityState === s}
        onclick={() => {
          capabilityState = s;
        }}
      >
        {s}
      </Button>
    {/each}
  </div>
</div>
