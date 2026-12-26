<script lang="ts" module>
  export const title = 'Tooltip placements';
  export const description =
    'Top, right, bottom, and left placement options. The triggers are spaced to leave room for each tooltip; a placement flips when there is not enough room.';
</script>

<script lang="ts">
  import { Button, Tooltip } from '@lostgradient/cinder';
</script>

<div
  style="display: grid; grid-template-columns: repeat(2, max-content); justify-content: center; gap: 4rem 10rem; padding: 3rem 1rem;"
>
  <!-- The side placements sit in the outer columns' facing edges, so their tooltips land in the gap
       between the columns and have room on a phone. A placement flips when there is no room. -->
  <Tooltip text="Placement: right" placement="right" closeOnPress={false}>
    <Button variant="secondary">Right</Button>
  </Tooltip>
  <Tooltip text="Placement: left" placement="left" closeOnPress={false}>
    <Button variant="secondary">Left</Button>
  </Tooltip>
  <Tooltip text="Placement: top" placement="top" closeOnPress={false}>
    <Button variant="secondary">Top</Button>
  </Tooltip>
  <Tooltip text="Placement: bottom" placement="bottom" closeOnPress={false}>
    <Button variant="secondary">Bottom</Button>
  </Tooltip>
</div>
