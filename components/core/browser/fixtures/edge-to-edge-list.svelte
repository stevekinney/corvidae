<script lang="ts">
  import { DataList, EdgeToEdgeList, StackedListItem } from '@lostgradient/cinder';

  const folders = [
    { id: 'inbox', name: 'Inbox', count: '12 unread' },
    { id: 'drafts', name: 'Drafts', count: '3 drafts' },
    { id: 'sent', name: 'Sent', count: 'Last sent today' },
  ];
</script>

<EdgeToEdgeList gutter="var(--cinder-pad-page)">
  <DataList items={folders} key={(folder) => folder.id}>
    {#snippet children(folder)}
      <StackedListItem>
        {#snippet title()}{folder.name}{/snippet}
        {#snippet meta()}{folder.count}{/snippet}
      </StackedListItem>
    {/snippet}
  </DataList>
</EdgeToEdgeList>
