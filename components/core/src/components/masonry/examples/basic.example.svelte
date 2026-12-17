<script lang="ts" module>
  export const title = 'Variable-height cards';
  export const description =
    'CSS columns pack uneven cards into a masonry-style waterfall while keeping DOM order intact.';
</script>

<script lang="ts">
  import { Card, Masonry } from '@lostgradient/cinder';
</script>

<!-- A card on the page background draws a border, so its edge shows in both themes. -->
<Masonry columns="3" gap="var(--cinder-space-4)" aria-label="Editorial cards">
  <Card edge="border">Short note.</Card>
  <Card edge="border">
    Longer content with enough copy to create a taller card. CSS columns balance the available
    vertical space without JavaScript measurement.
  </Card>
  <Card edge="border">Medium content with a couple of lines.</Card>
  <Card edge="border">
    Another taller item that demonstrates variable height placement across columns.
  </Card>
</Masonry>
