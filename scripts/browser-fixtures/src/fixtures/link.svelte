<script lang="ts">
  import {
    GroupedList,
    GroupedListItem,
    Link,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeaderCell,
    TableRow,
  } from '@lostgradient/cinder';

  const showTouchTarget = new URLSearchParams(globalThis.location.search).has('touchTarget');
  const showMoreLabel = new URLSearchParams(globalThis.location.search).has('moreLabel');
</script>

<!-- Links inside a text block must stay distinguishable without relying on color
     (WCAG 1.4.1 / axe link-in-text-block), so in-prose links use underline="always". -->
<p>
  Read the
  <Link href="/docs" underline="always">documentation</Link>
  for more details, or visit the
  <Link href="https://example.com" external underline="always">official site</Link>.
</p>

<!-- Underline/color variants shown as a standalone list (one link per row), not inside
     running prose. Outside a text block the hover/none treatments are an acceptable,
     intentional choice and don't trip axe's link-in-text-block rule. -->
<ul class="ul gap-2">
  <li><Link href="/pricing" underline="always">Always underlined</Link></li>
  <li><Link href="/pricing" underline="hover">Underline on hover</Link></li>
  <li><Link href="/pricing" underline="none">No underline</Link></li>
  <li><Link href="/pricing" color="inherit" underline="always">Inherits text color</Link></li>
  <li><Link href="/pricing" disabled>Disabled link</Link></li>
</ul>

<!-- The more form (COR-2329): the way out of a section to the page that holds the rest. -->
<div data-testid="link-more" class="link-more-layout">
  <h2 class="h2">Needs you</h2>
  <Link href="/reviews" variant="more">Open Reviews</Link>
</div>

<!-- A more link with a list row directly beneath it: the row, itself positioned and drawn after
     the link, must not cover the bottom of the link's hit area. -->
<div data-testid="link-more-over-row" class="link-more-over-row-layout margin-block-start-8">
  <div class="example-layout">
    <Link href="/health" variant="more">Open Health</Link>
  </div>
  <GroupedList aria-label="System problems">
    <GroupedListItem href="/health/storage">
      {#snippet title()}Storage is over its warning level{/snippet}
    </GroupedListItem>
  </GroupedList>
</div>

{#if showTouchTarget}
  <div data-testid="standalone-touch-target" class="link-hit-example">
    <Link href="/reviews" touchTarget>Open Reviews</Link>
  </div>
  <div data-testid="standalone-plain" class="link-hit-example">
    <Link href="/reviews">Open Reviews</Link>
  </div>
  <div data-testid="stacked-touch-targets" class="link-hit-example link-hit-stack">
    <div><Link href="/reviews" touchTarget>Run 01</Link></div>
    <div><Link href="/health" touchTarget>Run 02</Link></div>
  </div>
  <div data-testid="table-touch-target" class="link-hit-example">
    <Table caption="Workflow runs" fit>
      <TableHeader>
        <TableRow>
          <TableHeaderCell label="Run" sizing="content">Run</TableHeaderCell>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow><TableCell>Run 01</TableCell></TableRow>
        <TableRow>
          <TableCell truncate><Link href="/reviews" touchTarget>Run 02</Link></TableCell>
        </TableRow>
        <TableRow><TableCell>Run 03</TableCell></TableRow>
      </TableBody>
    </Table>
  </div>
{/if}

{#if showMoreLabel}
  <div data-testid="more-inline-label">
    <Link href="/reviews" variant="more">Event <code>12</code> failed</Link>
  </div>
  <div data-testid="plain-inline-label">
    <Link href="/reviews">Event <code>12</code> failed</Link>
  </div>
{/if}

<style>
  .link-hit-example {
    padding-block: calc(var(--cinder-space-1) * 10);
  }

  .link-hit-stack {
    display: grid;
    grid-auto-rows: calc(var(--cinder-space-1) * 7.5);
  }

  .ul {
    list-style: none;
    /* Leave room at the section boundary for the paragraph and list hit areas. */
    margin-block-start: var(--cinder-space-1);
    padding: 0;
    display: flex;
    flex-direction: column;
  }

  .link-more-layout {
    display: flex;
    align-items: center;
    justify-content: space-between;
    max-inline-size: 24rem;
  }

  .h2 {
    margin: 0;
    font-size: var(--cinder-text-xl);
  }

  .link-more-over-row-layout {
    max-inline-size: 24rem;
  }

  .example-layout {
    display: flex;
    justify-content: flex-end;
  }
</style>
