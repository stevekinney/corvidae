<script lang="ts">
  import { AppBar, Link } from '@lostgradient/cinder';

  const long = 'The Fern and Fig Neighborhood Ceramics Studio and Kiln Room on Larimer';
</script>

{#snippet shareIcon()}
  <svg class="cinder-icon-md" viewBox="0 0 24 24" aria-hidden="true">
    <path
      d="M12 3v12M7 8l5-5 5 5M5 14v6h14v-6"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
    />
  </svg>
{/snippet}

<!-- COR-3622: a link in the title snippet, short and long. -->
<div data-testid="short">
  <AppBar headingLevel={1} back={{ href: '/' }}>
    {#snippet title()}<Link href="#studio">Studio hours</Link>{/snippet}
  </AppBar>
</div>
<div data-testid="long">
  <AppBar back={{ href: '/' }} actions={[{ label: 'Share', icon: shareIcon, onclick: () => {} }]}>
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
<!-- COR-3626: Back as a button, and a left-to-right region that keeps its arrow. -->
<div data-testid="back-button">
  <AppBar title="Studio" back={{ onclick: () => {} }} />
</div>
<div data-testid="left-to-right-region" dir="ltr">
  <AppBar title="Studio" back={{ href: '/' }} />
</div>
