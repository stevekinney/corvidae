<script lang="ts">
  import { createListSelection } from './create-list-selection.svelte.ts';

  let { keys = ['a', 'b', 'c', 'd'] }: { keys?: string[] } = $props();
  const selection = createListSelection(() => keys);
</script>

<output>{[...selection.selected].sort().join(',')}</output>
{#each keys as key (key)}
  <button onclick={() => selection.toggle(key)}>{key}</button>
  <button onclick={() => selection.toggle(key, { range: true })}>Range {key}</button>
{/each}
<button onclick={selection.selectAll}>Select all</button>
<button onclick={selection.clear}>Clear</button>
<button onclick={() => selection.toggle('missing')}>Toggle missing</button>
