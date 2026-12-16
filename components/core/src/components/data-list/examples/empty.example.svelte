<script lang="ts" module>
  export const title = 'Empty state fallback';
  export const description =
    'When items is empty, the empty snippet renders inside a component-owned `<li class="cinder-data-list-empty">`. Put an EmptyState there so the list says what is missing and offers the next step.';
</script>

<script lang="ts">
  import { DataList, EmptyState, StackedListItem } from '@lostgradient/cinder';

  const members: { id: string; name: string }[] = [];
</script>

<DataList items={members} key={(m) => m.id}>
  {#snippet children(member)}
    <StackedListItem>
      {#snippet title()}{member.name}{/snippet}
    </StackedListItem>
  {/snippet}
  {#snippet empty()}
    <EmptyState
      kind="first-use"
      title="No team members yet"
      description="Invite a teammate and they will show up here."
      actions={[{ label: 'Invite a teammate', href: '/team/invite' }]}
    />
  {/snippet}
</DataList>
