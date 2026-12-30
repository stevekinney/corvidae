<script lang="ts">
  import TreeItem from '../tree-item/tree-item.svelte';
  import Tree from './tree.svelte';

  let { onSelectedIdsChange }: { onSelectedIdsChange: () => void } = $props();
</script>

<Tree aria-label="Files" selectionMode="single" {onSelectedIdsChange}>
  <TreeItem id="a" label="A">
    {#snippet row()}
      <details>
        <summary>More</summary>
        Inside
      </details>
    {/snippet}
  </TreeItem>
</Tree>
