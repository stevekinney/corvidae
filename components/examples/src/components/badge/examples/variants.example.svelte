<script lang="ts" module>
  export const title = 'Badge variants';
  export const description =
    'The semantic variants that carry their own colour. `info` paints the same as `neutral` (information is not something that needs attention), so only `neutral` is shown.';
</script>

<script lang="ts">
  import { Badge } from '@lostgradient/cinder';
</script>

<div class="example-preview-row">
  <Badge variant="neutral">Neutral</Badge>
  <Badge variant="success">Success</Badge>
  <Badge variant="warning">Warning</Badge>
  <Badge variant="danger">Danger</Badge>
  <Badge variant="accent">Accent</Badge>
</div>
