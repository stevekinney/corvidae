<script lang="ts" module>
  export const title = 'Frame from a time offset';
  export const description =
    'A frame one second in stands in for the picture, so the thumbnail is not blank. Only https, http, and blob sources load.';
</script>

<script lang="ts">
  import { VideoThumbnail } from '@lostgradient/cinder';
</script>

<VideoThumbnail
  src="https://example.com/media/intro.mp4"
  label="Product introduction"
  posterTime={1}
  ratio="16 / 9"
/>
