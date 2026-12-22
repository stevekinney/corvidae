<script lang="ts">
  import { DataList } from '../data-list/index.ts';
  import { StatusDot } from '@lostgradient/status-dot/components/status-dot/index.ts';
  import { StackedListItem } from './index.ts';

  let { leadingAlways = false }: { leadingAlways?: boolean } = $props();

  const rows = [
    {
      id: 'attempt-5',
      title: 'Attempt 5',
      line: 'Assistant, took 6 s, the notes didn’t mention the staging fix the release depends on',
    },
  ];
</script>

<!-- A goal attempt's row at a phone's 320px: `wrapMeta` makes line two one run of text (the dot,
     the word, then the meta), so its wrapped line starts at the row's text edge, not in a narrow
     column beside the word. -->
<div class="stacked-list-item-wrap-meta-fixture" data-testid="wrap-meta">
  <DataList items={rows} key={(row) => row.id}>
    {#snippet children(row)}
      <StackedListItem
        href="#attempt"
        wrapMeta
        metaTooltip={row.line}
        statusPlacement={leadingAlways ? 'leading-always' : 'leading'}
      >
        {#snippet status()}<StatusDot word="Check not met" size="sm" />{/snippet}
        {#snippet title()}{row.title}{/snippet}
        {#snippet time()}8:21 AM{/snippet}
        {#snippet meta()}{row.line}{/snippet}
      </StackedListItem>
    {/snippet}
  </DataList>
</div>

<!-- The same row with a trailing action, as a goal attempt has its Verdict button: line two wraps
     beside the action and never runs under it. -->
<div class="stacked-list-item-wrap-meta-fixture" data-testid="wrap-meta-action">
  <DataList items={rows} key={(row) => row.id}>
    {#snippet children(row)}
      <StackedListItem
        href="#attempt"
        wrapMeta
        statusPlacement={leadingAlways ? 'leading-always' : 'leading'}
        metaTooltip={row.line}
        actions={[{ label: 'Verdict', onclick: () => undefined }]}
        actionsLabel="Attempt 5 actions"
      >
        {#snippet status()}<StatusDot word="Check not met" size="sm" />{/snippet}
        {#snippet title()}{row.title}{/snippet}
        {#snippet time()}8:21 AM{/snippet}
        {#snippet meta()}{row.line}{/snippet}
      </StackedListItem>
    {/snippet}
  </DataList>
</div>

<div class="stacked-list-item-wrap-meta-fixture" data-testid="wrap-meta-blocks">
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

<div class="stacked-list-item-wrap-meta-fixture" data-testid="clamped-meta">
  <DataList items={rows} key={(row) => row.id}>
    {#snippet children(row)}
      <StackedListItem href="#clamped" metaLines={2}>
        {#snippet status()}<StatusDot word="Scheduled" size="sm" />{/snippet}
        {#snippet title()}{row.title}{/snippet}
        {#snippet meta()}{row.line}{/snippet}
      </StackedListItem>
    {/snippet}
  </DataList>
</div>

<style>
  .stacked-list-item-wrap-meta-fixture {
    inline-size: 20rem;
  }
  .fact {
    display: block;
  }
</style>
