<script lang="ts" module>
  export const title = "Media running to the card's edges";
  export const description =
    "mediaBleed runs the image slot to the card's left, right and top edges, with the card's radius on its top corners. Title and subtitle keep the card's padding.";
</script>

<script lang="ts">
  import { GridList } from '@lostgradient/cinder';
</script>

<GridList minColumnWidth="14rem" aria-label="Photos">
  <GridList.Item mediaBleed>
    {#snippet image()}
      <!-- A real app renders the photo's <img> here; it fills the slot's width. -->
      <div
        role="img"
        aria-label="A sunrise over the harbor"
        style="block-size: 6rem; background: var(--cinder-accent-background)"
      ></div>
    {/snippet}
    {#snippet title()}
      <strong>Sunrise</strong>
    {/snippet}
    {#snippet subtitle()}
      <span>Taken at 6:12</span>
    {/snippet}
  </GridList.Item>
</GridList>
