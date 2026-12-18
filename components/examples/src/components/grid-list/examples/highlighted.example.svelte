<script lang="ts" module>
  export const title = 'Highlighted item';
  export const description =
    'highlighted marks an item that wants attention, such as one just uploaded. Color is never the only signal, so the item carries a New badge.';
</script>

<script lang="ts">
  import { Badge, GridList } from '@lostgradient/cinder';
</script>

<GridList minColumnWidth="12rem" aria-label="Photos">
  <GridList.Item highlighted>
    {#snippet title()}
      <strong>Sunrise</strong>
    {/snippet}
    {#snippet subtitle()}
      Taken at the east pier
    {/snippet}
    {#snippet meta()}
      <Badge variant="accent">New</Badge>
    {/snippet}
  </GridList.Item>
  <GridList.Item>
    {#snippet title()}
      <strong>Harbor</strong>
    {/snippet}
    {#snippet subtitle()}
      Boats at low tide
    {/snippet}
  </GridList.Item>
</GridList>
