<script lang="ts">
  import { Link } from '@lostgradient/link/components/link/index.ts';
  import { StackedListItem } from '../stacked-list-item/index.ts';
  import {
    StatusDot,
    type StatusDotWordLabel,
  } from '@lostgradient/status-dot/components/status-dot/index.ts';
  import { DataList } from './index.ts';

  const rows: { id: string; title: string; status: StatusDotWordLabel }[] = [
    { id: 'one', title: 'Attempt 1', status: 'Running, checking the result' },
    { id: 'two', title: 'Attempt 2', status: 'Done' },
    { id: 'three', title: 'Attempt 3', status: 'Failed' },
  ];

  const groupRows = [
    { id: 'first', title: 'Attempt 1', group: false },
    { id: 'second', title: 'Attempt 2', group: false },
    { id: 'missed', title: 'Missed runs', group: true },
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

<!-- Two plain rows then a tinted group row (a row with `details`, as the missed runs row on the runs
     page): the row before the tint draws no hairline, so two edges do not sit side by side. -->
<div class="stacked-list-item-separators-fixture" data-testid="group-row">
  <DataList items={groupRows} key={(row) => row.id} statusColumn>
    {#snippet children(row)}
      {#if row.group}
        <StackedListItem tone="warning">
          {#snippet status()}<StatusDot word="Missed runs" qualifier={4} />{/snippet}
          {#snippet title()}{row.title}{/snippet}
          {#snippet time()}Oct 30{/snippet}
          {#snippet details()}<Link href="#schedule">View schedule</Link>{/snippet}
        </StackedListItem>
      {:else}
        <StackedListItem href="#attempt">
          {#snippet status()}<StatusDot word="Done" size="sm" />{/snippet}
          {#snippet title()}{row.title}{/snippet}
          {#snippet time()}8:21 AM{/snippet}
        </StackedListItem>
      {/if}
    {/snippet}
  </DataList>
</div>

<style>
  .stacked-list-item-separators-fixture {
    inline-size: 100%;
    margin-block-end: var(--cinder-space-4);
  }
</style>
