<script lang="ts">
  import { DataList } from '../data-list/index.ts';
  import { StatusDot } from '@lostgradient/status-dot/components/status-dot/index.ts';
  import { StackedListItem } from './index.ts';
  import StackedListItemWrapMetaFixture from './stacked-list-item-wrap-meta.fixture.svelte';
</script>

<StackedListItemWrapMetaFixture />

<div class="block-facts-fixture" data-testid="wrap-meta-blocks">
  <DataList items={[1, 2]} key={(row) => row}>
    {#snippet children(row)}
      <StackedListItem href={`#row-${row}`} wrapMeta>
        {#snippet status()}<StatusDot word="Scheduled" size="sm" />{/snippet}
        {#snippet title()}Schedule {row}{/snippet}
        {#snippet meta()}
          <span
            ><span class="fact">Every weekday at 9:00 AM</span><span class="fact"
              >Next run tomorrow morning</span
            ></span
          >
        {/snippet}
      </StackedListItem>
    {/snippet}
  </DataList>
</div>

<div class="block-facts-fixture" data-testid="clamped-meta">
  <DataList items={[1]} key={(row) => row}>
    {#snippet children()}
      <StackedListItem href="#clamped" metaLines={2}>
        {#snippet status()}<StatusDot word="Scheduled" size="sm" />{/snippet}
        {#snippet title()}A clamped row{/snippet}
        {#snippet meta()}A long line of metadata that wraps and remains clamped on a phone.{/snippet}
      </StackedListItem>
    {/snippet}
  </DataList>
</div>

<style>
  .block-facts-fixture {
    inline-size: calc(var(--cinder-space-8) * 10);
  }
  .fact {
    display: block;
  }
</style>
