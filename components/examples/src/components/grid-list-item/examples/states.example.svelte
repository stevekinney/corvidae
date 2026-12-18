<script lang="ts" module>
  export const title = 'Grid list item states';
  export const description =
    'GridList.Item inside its GridList parent: a linked tile, a selectable tile that is selected, a highlighted tile, one with actions, and one whose subtitle is clamped to two lines.';
</script>

<script lang="ts">
  import { Badge, Button, GridList } from '@lostgradient/cinder';

  let selected = $state(true);
</script>

<GridList minColumnWidth="14rem" aria-label="Projects">
  <GridList.Item href="/projects/atlas">
    {#snippet title()}<strong>Atlas</strong>{/snippet}
    {#snippet subtitle()}<span>Documentation site generator.</span>{/snippet}
    {#snippet meta()}<span>Updated 2 days ago</span>{/snippet}
  </GridList.Item>
  <GridList.Item selectable bind:selected>
    {#snippet title()}<strong>Beacon</strong>{/snippet}
    {#snippet subtitle()}<span>Observability dashboards.</span>{/snippet}
    {#snippet meta()}<span>Updated last week</span>{/snippet}
  </GridList.Item>
  <GridList.Item highlighted>
    {#snippet title()}<strong>Cinder</strong>{/snippet}
    {#snippet subtitle()}<span>Svelte component library.</span>{/snippet}
    {#snippet meta()}<Badge variant="accent">New</Badge>{/snippet}
  </GridList.Item>
  <GridList.Item>
    {#snippet title()}<strong>Phoenix</strong>{/snippet}
    {#snippet subtitle()}<span>Reactive runtime experiments.</span>{/snippet}
    {#snippet actions()}<Button size="sm" variant="secondary" label="Open Phoenix" />{/snippet}
  </GridList.Item>
  <GridList.Item subtitleLines={2}>
    {#snippet title()}<strong>Long-running research prototype</strong>{/snippet}
    {#snippet subtitle()}
      <span>
        A subtitle long enough to need more than two lines, so it is clamped with an ellipsis rather
        than growing the tile past its neighbours in the row.
      </span>
    {/snippet}
  </GridList.Item>
</GridList>
