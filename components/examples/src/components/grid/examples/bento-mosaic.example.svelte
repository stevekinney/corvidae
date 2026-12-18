<script lang="ts" module>
  export const title = 'Asymmetric bento mosaic';
  export const description =
    'A deliberate feature-tile mosaic recipe: Grid with narrowCollapseEnabled and Grid.Item span/rowSpan replace the retired BentoGrid/BentoCell components.';
</script>

<script lang="ts">
  import { Card, Grid } from '@lostgradient/cinder';
</script>

<Grid
  as="section"
  columns="repeat(4, minmax(0, 1fr))"
  gap="var(--cinder-space-4)"
  narrowCollapseEnabled
  aria-label="Product highlights"
>
  <!-- A tile that has no content to part it from the page draws a border, in both themes. -->
  <Grid.Item span={2} rowSpan={2}>
    <Card edge="border">Realtime analytics</Card>
  </Grid.Item>
  <Grid.Item>
    <Card edge="border">Workflow automation</Card>
  </Grid.Item>
  <Grid.Item rowSpan={2}>
    <Card edge="border">Compliance controls</Card>
  </Grid.Item>
  <Grid.Item>
    <Card edge="border">Usage insights</Card>
  </Grid.Item>
  <Grid.Item span={4}>
    <Card edge="border">Team collaboration</Card>
  </Grid.Item>
</Grid>
