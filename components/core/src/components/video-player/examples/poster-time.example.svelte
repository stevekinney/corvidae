<script lang="ts" module>
  export const title = 'Poster frame from a time offset';
  export const description =
    'A frame from one second in stands in for the poster, so the first frame is not blank. Play still starts at the beginning, not at the poster frame.';
</script>

<script lang="ts">
  import { VideoPlayer } from '@lostgradient/cinder';
</script>

<VideoPlayer
  src="https://example.com/media/intro.mp4"
  label="Product introduction"
  posterTime={1}
/>
