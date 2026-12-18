<script lang="ts" module>
  export const title = 'Explicit placement';
  export const description =
    'A 12-column grid using Grid.Item for spans while plain children use auto-placement.';
</script>

<script lang="ts">
  import { Card, Grid } from '@lostgradient/cinder';
</script>

<Grid columns={12} gap="var(--cinder-space-4)" aria-label="Profile layout">
  <Grid.Item span={6}>
    <Card edge="border">First name</Card>
  </Grid.Item>
  <Grid.Item span={6}>
    <Card edge="border">Last name</Card>
  </Grid.Item>
  <Grid.Item span={12}>
    <Card edge="border">Email address</Card>
  </Grid.Item>
</Grid>
