<script lang="ts" module>
  export const title = 'Edge-to-edge list';
  export const description =
    'Run a list to the screen edges on a phone inside a page with its own gutter. The frame stands in for the page: its padding is the gutter, below 640px the hairlines reach the frame edge, and the row text stays on the page edge.';
</script>

<script lang="ts">
  import { DataList, EdgeToEdgeList, StackedListItem } from '@lostgradient/cinder';

  const members = [
    { id: 'alice', name: 'Alice Chen', role: 'Engineer', status: 'Active' },
    { id: 'bob', name: 'Bob Osei', role: 'Designer', status: 'Active' },
    { id: 'carol', name: 'Carol Mwangi', role: 'Product', status: 'Invited' },
  ];
</script>

<div
  style="padding-inline: var(--cinder-pad-page); border: var(--cinder-border-width) solid var(--cinder-border); border-radius: var(--cinder-radius-lg); overflow: hidden;"
>
  <EdgeToEdgeList gutter="var(--cinder-pad-page)">
    <DataList items={members} key={(member) => member.id}>
      {#snippet children(member)}
        <StackedListItem>
          {#snippet title()}{member.name}{/snippet}
          {#snippet meta()}{member.role}, {member.status}{/snippet}
        </StackedListItem>
      {/snippet}
    </DataList>
  </EdgeToEdgeList>
</div>
