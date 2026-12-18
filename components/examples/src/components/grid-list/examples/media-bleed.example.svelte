<script lang="ts" module>
  export const title = "Media running to the card's edges";
  export const description =
    "mediaBleed runs the image slot to the card's left, right and top edges, with the card's radius on its top corners. Title and subtitle keep the card's padding.";
</script>

<script lang="ts">
  import { GridList, Image } from '@lostgradient/cinder';

  // A small illustration stands in for the photograph: a sun over water, so the slot shows a
  // picture and never an empty block.
  const harborIllustration =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='480' height='192' viewBox='0 0 480 192'%3E%3Crect width='480' height='192' fill='%23fde8d0'/%3E%3Ccircle cx='340' cy='78' r='34' fill='%23f59e0b'/%3E%3Crect y='110' width='480' height='82' fill='%230e7490'/%3E%3Cpath d='M0 140h480M0 164h480' stroke='%23ffffff' stroke-opacity='.35' stroke-width='3'/%3E%3C/svg%3E";
</script>

<GridList minColumnWidth="14rem" aria-label="Photos">
  <GridList.Item mediaBleed>
    {#snippet image()}
      <Image
        src={harborIllustration}
        alt="A sunrise over the harbor"
        ratio="5 / 2"
        width={480}
        height={192}
      />
    {/snippet}
    {#snippet title()}
      <strong>Sunrise</strong>
    {/snippet}
    {#snippet subtitle()}
      <span>Taken at 6:12</span>
    {/snippet}
  </GridList.Item>
</GridList>
