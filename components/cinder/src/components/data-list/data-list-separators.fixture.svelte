<script lang="ts">
  import { StackedListItem } from '../stacked-list-item/index.ts';
  import { StatusDot, type StatusDotWordLabel } from '../status-dot/index.ts';
  import { DataList } from './index.ts';

  const rows: { id: string; title: string; status: StatusDotWordLabel }[] = [
    { id: 'one', title: 'Attempt 1', status: 'Running, checking the result' },
    { id: 'two', title: 'Attempt 2', status: 'Passed' },
    { id: 'three', title: 'Attempt 3', status: 'Failed' },
  ];
</script>

<!-- A three-row ungrouped DataList: a hairline between the rows, none after the last. The first
     row's status is longer than the status column, so it wraps inside the column and never runs
     into the title. -->
<div class="stacked-list-item-separators-fixture" data-testid="ungrouped">
  <DataList items={rows} key={(row) => row.id} statusColumn>
    {#snippet children(row)}
      <StackedListItem href="#attempt">
        {#snippet status()}<StatusDot word={row.status} size="sm" />{/snippet}
        {#snippet title()}{row.title}{/snippet}
        {#snippet time()}8:21 AM{/snippet}
      </StackedListItem>
    {/snippet}
  </DataList>
</div>

<!-- The same three rows in one group: the header draws the group's divider, so the group's last
     row draws none. -->
<div class="stacked-list-item-separators-fixture" data-testid="grouped">
  <DataList
    items={rows}
    key={(row) => row.id}
    statusColumn
    groupBy={() => ({ key: 'today', label: 'Today' })}
  >
    {#snippet children(row)}
      <StackedListItem href="#attempt">
        {#snippet status()}<StatusDot word={row.status} size="sm" />{/snippet}
        {#snippet title()}{row.title}{/snippet}
        {#snippet time()}8:21 AM{/snippet}
      </StackedListItem>
    {/snippet}
  </DataList>
</div>

<style>
  .stacked-list-item-separators-fixture {
    inline-size: min(100%, 60rem);
    margin-block-end: var(--cinder-space-4);
  }
</style>
