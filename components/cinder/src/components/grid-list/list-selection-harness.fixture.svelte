<script lang="ts">
  import { GridList } from './index.ts';
  import { createListSelection } from './create-list-selection.svelte.ts';

  let { keys = ['a', 'b', 'c', 'd'], cards = false }: { keys?: string[]; cards?: boolean } =
    $props();
  const selection = createListSelection(() => keys);
  let range = false;
</script>

<output>{[...selection.selected].sort().join(',')}</output>
{#if cards}
  <div onpointerdowncapture={(event) => (range = event.shiftKey)}>
    <GridList aria-label="Selectable photos">
      {#each keys as key (key)}
        <GridList.Item
          selectable
          selected={selection.selected.has(key)}
          onSelectedChangeRequest={() => {
            selection.toggle(key, { range });
            range = false;
            return selection.selected.has(key);
          }}
        >
          {#snippet title()}{key}{/snippet}
        </GridList.Item>
      {/each}
    </GridList>
  </div>
{:else}
  {#each keys as key (key)}
    <button onclick={() => selection.toggle(key)}>{key}</button>
    <button onclick={() => selection.toggle(key, { range: true })}>Range {key}</button>
  {/each}
{/if}
<button onclick={selection.selectAll}>Select all</button>
<button onclick={selection.clear}>Clear</button>
<button onclick={() => selection.toggle('missing')}>Toggle missing</button>
