<script lang="ts">
  import { AppBar, Link } from '@lostgradient/cinder';

  const long = 'The Fern and Fig Neighborhood Ceramics Studio and Kiln Room on Larimer';
</script>

<!-- COR-3622: a link in the title snippet, short and long. -->
<div data-testid="short">
  <AppBar headingLevel={1} back={{ href: '/' }}>
    {#snippet title()}<Link href="#studio">Studio hours</Link>{/snippet}
  </AppBar>
</div>
<div data-testid="long">
  <AppBar back={{ href: '/' }} actions={[{ label: 'Share', onclick: () => {} }]}>
    {#snippet title()}<Link href="#studio">{long}</Link>{/snippet}
  </AppBar>
</div>
<div data-testid="bare">
  <AppBar>
    {#snippet title()}<Link href="#studio">{long}</Link>{/snippet}
  </AppBar>
</div>
<div data-testid="text">
  <AppBar title={long} back={{ href: '/' }} />
</div>
