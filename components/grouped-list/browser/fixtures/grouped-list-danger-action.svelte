<script lang="ts">
  import { default as GroupedListItem } from '@lostgradient/grouped-list/components/grouped-list-item/index.ts';
  import { default as GroupedList } from '@lostgradient/grouped-list/components/grouped-list/index.ts';
  import UserMinus from '@lucide/svelte/icons/user-minus';
</script>

<!-- COR-3649: a destructive row action with an icon, beside an ordinary one and alone. -->
{#snippet removeIcon()}<UserMinus />{/snippet}

<GroupedList aria-label="Paired computers">
  <GroupedListItem
    data-testid="pair"
    actions={[
      { label: 'Rename' },
      { label: 'Remove access', variant: 'ghost-danger', icon: removeIcon },
    ]}
  >
    {#snippet title()}Studio desktop{/snippet}
    {#snippet subtitle()}Paired yesterday{/snippet}
  </GroupedListItem>
  <GroupedListItem
    data-testid="alone"
    actions={[{ label: 'Remove access', variant: 'ghost-danger', icon: removeIcon }]}
  >
    {#snippet title()}Reading-room computer with a much longer name than the others{/snippet}
    {#snippet subtitle()}Paired, and it has not connected since it was set up last week{/snippet}
  </GroupedListItem>
</GroupedList>
