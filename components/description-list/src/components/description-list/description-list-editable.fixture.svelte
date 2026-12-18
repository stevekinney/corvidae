<script lang="ts">
  import DescriptionList from './description-list.svelte';
  import type { DescriptionListItem } from './description-list.types.ts';

  let { onClose }: { onClose?: () => void } = $props();
  let energy = $state<string | undefined>();
  const items = $derived<DescriptionListItem[]>([
    {
      term: 'Context',
      definition: { type: 'editable', value: 'Home', editor, ...(onClose ? { onClose } : {}) },
    },
    { term: 'Energy', definition: { type: 'editable', value: energy, editor: energyEditor } },
    { term: 'Start', definition: { type: 'editable', emptyLabel: 'Add', editor } },
  ]);
</script>

{#snippet editor()}
  <input aria-label="Value" />
{/snippet}

{#snippet energyEditor({ close }: { close: () => void })}
  <button
    type="button"
    onclick={() => {
      energy = 'High';
      close();
    }}>Done</button
  >
{/snippet}

<DescriptionList {items} variant="fields" />
