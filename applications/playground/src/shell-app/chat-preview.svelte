<script lang="ts">
  import { Button, Combobox } from '@lostgradient/cinder';
  import type { Snippet } from 'svelte';

  let {
    examples,
    children,
  }: {
    examples: readonly { scenario: string; title: string }[];
    children: Snippet<[string]>;
  } = $props();

  const options = $derived(
    examples.map(({ scenario, title }) => ({ value: scenario, label: title })),
  );
  let scenario = $state('basic');
  let revision = $state(0);
</script>

<div class="chat-controls">
  <div class="chat-controls__state">
    <Combobox
      id="chat-state"
      label="Chat state"
      presentation="picker"
      size="sm"
      searchPlaceholder="Search chat states"
      {options}
      maxVisibleOptions={options.length}
      noMatchLabel={(query) => `No chat states match “${query}”.`}
      value={scenario}
      onValueChange={(next) => (scenario = next)}
    />
  </div>
  <Button variant="secondary" size="sm" label="Restart example" onclick={() => revision++} />
</div>
{#key `${scenario}:${revision}`}
  {@render children(scenario)}
{/key}

<style>
  .chat-controls {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    gap: var(--cinder-space-3);
    margin-block-end: var(--cinder-space-4);
  }
  .chat-controls__state {
    flex: 1 1 17rem;
    min-inline-size: 0;
    max-inline-size: 32rem;
  }
</style>
