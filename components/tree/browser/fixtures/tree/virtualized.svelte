<script lang="ts">
  import { default as Tree } from '@lostgradient/tree/components/tree/index.ts';

  type TreeDataItem = { id: string; label: string };

  const items: TreeDataItem[] = Array.from({ length: 10_000 }, (_, index) => ({
    id: `virtual-file-${index}`,
    label: `Virtual file ${index}`,
  }));
</script>

<Tree
  aria-label="Virtualized files"
  {items}
  virtualized
  virtualizationEstimatedRowHeight={36}
  virtualizationHeight={320}
  class="virtualized-fixture-tree rounded-medium"
/>

<style>
  :global(.virtualized-fixture-tree) {
    border: 1px solid var(--cinder-border);
  }
</style>
