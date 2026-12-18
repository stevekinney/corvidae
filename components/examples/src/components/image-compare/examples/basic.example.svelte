<script lang="ts" module>
  export const title = 'Side by side';
  export const description =
    'Two captioned panes that scroll together, so two screenshots of one screen stay row for row.';
</script>

<script lang="ts">
  import { ImageCompare } from '@lostgradient/cinder';

  function capture(fill: string) {
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='320' height='200'><rect width='320' height='200' fill='#ffffff'/><rect x='20' y='140' width='280' height='40' rx='4' fill='${fill}'/></svg>`;
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
  }
</script>

<ImageCompare
  before={{
    src: capture('#1b2433'),
    alt: 'Checkout form, round 2',
    label: 'Round 2',
    caption: 'previous version',
  }}
  after={{
    src: capture('#4537c9'),
    alt: 'Checkout form, round 3',
    label: 'Round 3',
    caption: 'this round',
  }}
/>
