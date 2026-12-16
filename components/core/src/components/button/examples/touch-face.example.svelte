<script lang="ts" module>
  export const title = 'Touch-sized button face';
  export const description =
    'Set touchFace to make the visible button at least 44px tall and wide on coarse pointers. Both faces use the same size on fine pointers.';
</script>

<script lang="ts">
  import { Button } from '@lostgradient/cinder';
</script>

<div class="example-preview-row">
  <Button size="sm" variant="secondary" label="Read details" touchFace />
  <Button size="sm" variant="secondary" label="Read history" />
</div>
