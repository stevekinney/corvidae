<script lang="ts" module>
  export const title = 'Tooltip placements';
  export const description =
    'Top, right, bottom, and left placement options. The triggers sit far enough apart that each tooltip lands in empty space and never covers a neighbouring trigger.';
</script>

<script lang="ts">
  import { Button, Tooltip } from '@lostgradient/cinder';
</script>

<div
  style="display: grid; grid-template-columns: repeat(2, max-content); justify-content: center; gap: 4rem 10rem; padding: 3rem 1rem;"
>
  <Tooltip text="Appears above" placement="top">
    <Button variant="secondary">Top</Button>
  </Tooltip>
  <Tooltip text="Appears to the right" placement="right">
    <Button variant="secondary">Right</Button>
  </Tooltip>
  <Tooltip text="Appears below" placement="bottom">
    <Button variant="secondary">Bottom</Button>
  </Tooltip>
  <Tooltip text="Appears to the left" placement="left">
    <Button variant="secondary">Left</Button>
  </Tooltip>
</div>
