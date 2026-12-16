<script lang="ts" module>
  export const title = 'Edge-to-edge list';
  export const description =
    'Run a list to the screen edges on a phone inside a page with its own gutter. Below 640px its hairlines reach both sides of the screen while the row text stays on the page edge.';
</script>

<script lang="ts">
  import { DataList, EdgeToEdgeList, StackedListItem } from '@lostgradient/cinder';

  const runs = [
    { id: 'run-12', name: 'Nightly digest', status: 'Succeeded' },
    { id: 'run-11', name: 'Weekly export', status: 'Succeeded' },
    { id: 'run-10', name: 'Backfill', status: 'Failed' },
  ];
</script>

<div style="padding-inline: var(--cinder-pad-page);">
  <EdgeToEdgeList gutter="var(--cinder-pad-page)">
    <DataList items={runs} key={(run) => run.id}>
      {#snippet children(run)}
        <StackedListItem>
          {#snippet title()}{run.name}{/snippet}
          {#snippet meta()}{run.status}{/snippet}
        </StackedListItem>
      {/snippet}
    </DataList>
  </EdgeToEdgeList>
</div>
