<script lang="ts">
  import { AppBar } from '@lostgradient/cinder';

  const title = 'The Fern and Fig Neighborhood Kitchen and Bar on Larimer';
</script>

<!-- COR-3558: a long title, wrapped and cut. -->
<div data-testid="wrapped">
  <AppBar {title} titleWrap headingLevel={1} back={{ href: '/' }} />
</div>
<div data-testid="cut">
  <AppBar {title} back={{ href: '/' }} />
</div>
