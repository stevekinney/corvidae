<!--
  Rows with a stale age beside a trailing value, for `grouped-list-stale-baseline.playwright.ts`
  (COR-3629), in a narrow and a wide box.
-->
<script lang="ts">
  import { GroupedList, GroupedListItem } from '@lostgradient/cinder';

  const WIDTHS = [360, 720];
</script>

{#each WIDTHS as width (width)}
  <div style="inline-size: {width}px">
    <GroupedList aria-label="Time-led {width}">
      <GroupedListItem href="#row" timeWindow="2–8 pm" staleAge="11 wk" data-testid="timed-{width}">
        {#snippet title()}Sunken Ship{/snippet}
        {#snippet trailing()}1.3 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem href="#row" timeWindow="2–8 pm" data-testid="fresh-{width}">
        {#snippet title()}Sunken Ship{/snippet}
        {#snippet trailing()}1.3 mi{/snippet}
      </GroupedListItem>
    </GroupedList>
    <GroupedList aria-label="Widest {width}" timeColumn="widest">
      <GroupedListItem timeWindow="2–8 pm" staleAge="11 wk" data-testid="widest-{width}">
        {#snippet title()}Sunken Ship{/snippet}
        {#snippet trailing()}1.3 mi{/snippet}
      </GroupedListItem>
    </GroupedList>
    <GroupedList aria-label="Basic {width}">
      <GroupedListItem staleAge="11 wk" data-testid="basic-{width}">
        {#snippet title()}Larimer Lantern{/snippet}
        {#snippet trailing()}0.2 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem
        staleAge="11 wk"
        staleLabel="Checked 11 weeks ago"
        actions={[{ label: 'Confirm' }]}
        data-testid="actions-{width}"
      >
        {#snippet title()}Larimer Lantern{/snippet}
        {#snippet trailing()}0.2 mi{/snippet}
      </GroupedListItem>
    </GroupedList>
  </div>
{/each}
