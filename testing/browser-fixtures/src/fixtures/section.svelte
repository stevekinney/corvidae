<script lang="ts">
  import { Button, DescriptionList, Link, Section } from '@lostgradient/cinder';

  const rows = [1, 2, 3, 4, 5, 6, 7, 8];
  const showEmptyCases = new URLSearchParams(globalThis.location.search).has('empty');
</script>

{#snippet actions()}
  <Button size="sm" variant="secondary">See all</Button>
{/snippet}

<!-- A short flex column that scrolls: the case where a flex item with overflow hidden collapses. -->
<div id="section-scroll-parent" class="section-scroll-parent-layout">
  <Section title="Tonight" description="Eight stops" {actions}>
    {#each rows as row (row)}
      <p class="section-row section-row-layout">Stop {row}</p>
    {/each}
  </Section>
  <Section title="Saved">
    <p>Nothing saved yet.</p>
  </Section>
</div>

<!-- Levels 2 and 3 share a size. Deeper headings are smaller and muted. -->
<div data-testid="section-levels">
  <Section title="Activity">
    <Section level={3} title="Tool calls">
      <Section level={4} title="Lookup order">
        <p class="paragraph">Ran in 0.4 s.</p>
      </Section>
    </Section>
  </Section>
</div>

<!-- A small "more" link as the action (COR-2329): centred on the title's line like a button. -->
<div data-testid="section-more-link">
  <Section title="Needs attention">
    {#snippet actions()}<Link href="/health" variant="more">Open Health</Link>{/snippet}
    <p class="paragraph">Nothing needs attention.</p>
  </Section>
</div>

{#if showEmptyCases}
  <Section title="Scheduling" description="The next seven days">
    {#snippet children()}{/snippet}
  </Section>
  <Section title="Run details" level={3}>
    <DescriptionList items={[{ term: 'Workflow', definition: 'Refresh the index' }]} />
  </Section>
{/if}

<style>
  .section-scroll-parent-layout {
    display: flex;
    flex-direction: column;
    block-size: 10rem;
    overflow: auto;
  }

  .section-row-layout {
    margin: 0;
    block-size: 3rem;
    overflow: hidden;
  }

  .paragraph {
    margin: 0;
  }
</style>
