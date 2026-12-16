<script lang="ts" module>
  export const title = 'Wipe';
  export const description =
    'The two images overlap; drag the handle or use the slider to move the divider between them.';
</script>

<script lang="ts">
  import { ImageCompare } from '@lostgradient/cinder';

  function capture(fill: string) {
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='320' height='200'><rect width='320' height='200' fill='#ffffff'/><rect x='20' y='140' width='280' height='40' rx='4' fill='${fill}'/></svg>`;
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
  }

  let position = $state(0.5);
</script>

<!-- The wipe is as wide as its image and starts at the leading edge; a page that wants it centred
     centres it, as here, so it does not sit stranded in the corner of a wide row. -->
<div style="display: grid; justify-items: center;">
  <ImageCompare
    mode="wipe"
    bind:position
    before={{ src: capture('#1b2433'), alt: 'Checkout form, round 2', label: 'Round 2' }}
    after={{ src: capture('#4537c9'), alt: 'Checkout form, round 3', label: 'Round 3' }}
  />
</div>
