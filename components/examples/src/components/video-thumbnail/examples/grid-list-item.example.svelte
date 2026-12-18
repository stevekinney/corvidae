<script lang="ts" module>
  export const title = 'Preview on hover in a grid card';
  export const description =
    "In a GridListItem's image snippet the whole card is the hover host, because the card's stretched link takes the pointer over the thumbnail. Hover or focus plays the video; leaving pauses it and returns to the chosen frame.";
</script>

<script lang="ts">
  import { GridList, VideoThumbnail } from '@lostgradient/cinder';
</script>

<GridList minColumnWidth="16rem" aria-label="Recordings">
  <GridList.Item href="/recordings/intro">
    {#snippet image()}
      <VideoThumbnail
        src="/media/intro.mp4"
        label=""
        posterTime={1}
        ratio="16 / 9"
        duration="3:20"
        previewOnHover
      />
    {/snippet}
    {#snippet title()}
      Product introduction
    {/snippet}
  </GridList.Item>
</GridList>
