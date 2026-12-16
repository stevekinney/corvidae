<script lang="ts" module>
  export const title = 'Clamped subtitle';
  export const description =
    'subtitleLines caps the subtitle at one or two lines with an ellipsis, so a long subtitle cannot stretch a card far past its neighbours. The full text stays in the DOM, and subtitleTooltip lets a pointer read it.';
</script>

<script lang="ts">
  import { GridList } from '@lostgradient/cinder';
</script>

<GridList minColumnWidth="12rem" aria-label="Videos">
  <GridList.Item subtitleLines={1} subtitleTooltip="Uploaded three days ago by the harbor team">
    {#snippet title()}
      <strong>Harbor at dusk</strong>
    {/snippet}
    {#snippet subtitle()}
      <span>Uploaded three days ago by the harbor team</span>
    {/snippet}
  </GridList.Item>
</GridList>
