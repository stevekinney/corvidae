<script lang="ts" module>
  export const title = 'Selectable items';
  export const description =
    'Select photos individually, or hold Shift to select a range. The action bar shows the selected count and can select or clear every item. The list and its bar share one scroll region, so the bar docks to that region and never covers a card; scroll padding keeps a focused card clear of it.';
</script>

<script lang="ts">
  import { Button, DockedActionBar, GridList, createListSelection } from '@lostgradient/cinder';

  const photos = [
    { id: 'sunrise', name: 'Sunrise', detail: 'Taken at the east pier' },
    { id: 'harbor', name: 'Harbor', detail: 'Boats at low tide' },
    { id: 'market', name: 'Market', detail: 'Saturday morning stalls' },
  ];
  const selection = createListSelection(() => photos.map((photo) => photo.id));
  let range = false;
</script>

<div
  style="display: flex; flex-direction: column; gap: var(--cinder-space-3); max-block-size: 24rem; overflow-y: auto; scroll-padding-block-end: 6rem;"
  onpointerdowncapture={(event) => (range = event.shiftKey)}
  onkeydowncapture={() => (range = false)}
>
  <GridList minColumnWidth="12rem" aria-label="Photos">
    {#each photos as photo (photo.id)}
      <GridList.Item
        selectable
        selected={selection.selected.has(photo.id)}
        onSelectedChangeRequest={() => {
          selection.toggle(photo.id, { range });
          range = false;
          return selection.selected.has(photo.id);
        }}
      >
        {#snippet title()}
          <strong>{photo.name}</strong>
        {/snippet}
        {#snippet subtitle()}
          {photo.detail}
        {/snippet}
      </GridList.Item>
    {/each}
  </GridList>
  <DockedActionBar label="Photo selection">
    <output>{selection.selected.size} selected</output>
    {#snippet actions()}
      <Button variant="secondary" size="sm" onclick={selection.selectAll}>Select all</Button>
      <Button variant="secondary" size="sm" onclick={selection.clear}>Clear</Button>
    {/snippet}
  </DockedActionBar>
</div>
