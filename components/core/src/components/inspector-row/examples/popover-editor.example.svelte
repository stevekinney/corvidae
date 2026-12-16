<script lang="ts" module>
  export const title = 'A custom editor in a popover';
  export const description =
    'An editor snippet opens in a popover anchored to the value and ends the edit with commit or cancel. It receives the current value, so the choice already selected carries a check mark and aria-pressed, never a different fill. A disabled row is read-only.';
</script>

<script lang="ts">
  import Check from '@lucide/svelte/icons/check';
  import { Button, Inspector, InspectorRow } from '@lostgradient/cinder';

  let owner = $state('Ada Lovelace');
  const owners = ['Ada Lovelace', 'Grace Hopper'];
</script>

<div style="max-inline-size: 22rem;">
  <Inspector header="Details">
    <InspectorRow
      label="Owner"
      editLabel="Choose an owner"
      current={owner}
      onCommit={(next) => {
        if (typeof next === 'string') owner = next;
      }}
    >
      {#snippet value()}{owner}{/snippet}
      {#snippet editor({ commit, cancel, current })}
        <div style="display: flex; gap: 0.5rem; padding: 0.5rem;">
          {#each owners as name (name)}
            <Button
              size="sm"
              variant="secondary"
              aria-pressed={current === name}
              onclick={() => commit(name)}
            >
              {#snippet leadingIcon()}{#if current === name}<Check />{/if}{/snippet}
              {name}
            </Button>
          {/each}
          <Button size="sm" variant="ghost" onclick={() => cancel()}>Cancel</Button>
        </div>
      {/snippet}
    </InspectorRow>
    <InspectorRow label="Created" disabled>
      {#snippet value()}Nov 10, 2026{/snippet}
    </InspectorRow>
  </Inspector>
</div>
