<script lang="ts" module>
  export const title = 'A link to the full set';
  export const description =
    'A group that shows only part of its set ends in a `more` link, 8px under the group and on its edge, instead of a link placed after the list.';
</script>

<script lang="ts">
  import { GroupedList, GroupedListItem } from '@lostgradient/cinder';
</script>

<GroupedList
  header="Recent events"
  footer="Showing the latest 3 of 128 events."
  more={{ label: 'View the whole History', href: '/history' }}
>
  <GroupedListItem href="/events/1">
    {#snippet title()}Workflow started{/snippet}
  </GroupedListItem>
  <GroupedListItem href="/events/2">
    {#snippet title()}Activity scheduled{/snippet}
  </GroupedListItem>
  <GroupedListItem href="/events/3">
    {#snippet title()}Activity completed{/snippet}
  </GroupedListItem>
</GroupedList>
