<script lang="ts" module>
  export const title = 'Auto-fill cards';
  export const description =
    'Grid can create intrinsic responsive columns from a minimum item width.';
</script>

<script lang="ts">
  import { Card, Grid } from '@lostgradient/cinder';
</script>

<!-- A card on the page background draws a border, so its edge shows in both themes. -->
<Grid minItemWidth="14rem" gap="var(--cinder-space-4)">
  <Card edge="border">Analytics</Card>
  <Card edge="border">Integrations</Card>
  <Card edge="border">Billing</Card>
  <Card edge="border">Audit log</Card>
</Grid>
