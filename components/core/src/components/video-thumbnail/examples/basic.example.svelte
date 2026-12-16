<script lang="ts" module>
  export const title = 'Frame from a time offset';
  export const description =
    'A frame one second in stands in for the picture, so the thumbnail is not blank. It carries a play mark and the video length, and fills the width of whatever holds it: a card-sized wrapper keeps it a thumbnail. Only https, http, and blob sources load.';
</script>

<script lang="ts">
  import { VideoThumbnail } from '@lostgradient/cinder';
</script>

<div style="max-inline-size: 20rem;">
  <VideoThumbnail
    src="/media/intro.mp4"
    label="Product introduction, 3 minutes 20 seconds"
    posterTime={1}
    duration="3:20"
  />
</div>
