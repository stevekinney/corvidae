<script lang="ts" module>
  export const title = 'Card, edge-to-edge on mobile';
  export const description = 'A card that bleeds to the viewport edge below the mobile breakpoint.';
</script>

<script lang="ts">
  import { Card } from '@lostgradient/cinder';
</script>

<!-- The page's side padding is at least the card's bleed, so the card reaches the edge and no further. -->
<div style="padding-inline: var(--cinder-card-mobile-bleed);">
  <Card edgeToEdgeOnMobile>
    <div
      style="min-block-size: 8rem; border: var(--cinder-border-width) dashed var(--cinder-border); border-radius: var(--cinder-radius-sm);"
    ></div>
  </Card>
</div>
