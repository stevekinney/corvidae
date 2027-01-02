<script lang="ts" module>
  export const title = 'Side by side';
  export const description =
    'Two captioned panes that scroll together, so two screenshots of one screen stay row for row.';
</script>

<script lang="ts">
  import {
    ImageCompare,
    Segment,
    SegmentedControl,
    type ImageCompareMode,
  } from '@lostgradient/cinder';

  let mode = $state<ImageCompareMode>('side-by-side');

  function capture(fill: string) {
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='480' height='300'><rect width='480' height='300' fill='#fff'/><rect width='480' height='42' fill='#f1f3f9'/><text x='24' y='27' font-family='sans-serif' font-size='16' fill='#20283a'>Checkout</text><text x='24' y='76' font-family='sans-serif' font-size='14' fill='#20283a'>Payment details</text><text x='24' y='105' font-family='sans-serif' font-size='12' fill='#475569'>Card number</text><rect x='24' y='114' width='432' height='38' rx='6' fill='#fff' stroke='#94a3b8'/><text x='36' y='138' font-family='sans-serif' font-size='13' fill='#64748b'>1234 1234 1234 1234</text><text x='24' y='180' font-family='sans-serif' font-size='12' fill='#475569'>Name on card</text><rect x='24' y='190' width='432' height='38' rx='6' fill='#fff' stroke='#94a3b8'/><rect x='24' y='244' width='432' height='38' rx='6' fill='${fill}'/><text x='240' y='268' text-anchor='middle' font-family='sans-serif' font-size='13' fill='#fff'>Pay $48.00</text></svg>`;
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
  }
</script>

<SegmentedControl
  id="image-compare-mode"
  selectionMode="single"
  bind:value={mode}
  label="Comparison mode"
>
  <Segment value="side-by-side">Side by side</Segment>
  <Segment value="wipe">Wipe</Segment>
  <Segment value="difference">Difference</Segment>
</SegmentedControl>
<ImageCompare
  {mode}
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
