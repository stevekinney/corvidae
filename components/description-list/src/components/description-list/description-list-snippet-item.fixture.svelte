<!-- Rows built from data share one `definition` snippet, beside one that takes nothing. -->
<script lang="ts">
  import DescriptionList from './description-list.svelte';
  import type { DescriptionListItem } from './description-list.types.ts';

  const OWNERS = [
    { name: 'Ada Lovelace', href: '/people/ada' },
    { name: 'Grace Hopper', href: '/people/grace' },
  ];

  const items = $derived<DescriptionListItem[]>([
    ...OWNERS.map((owner) => ({ id: owner.href, term: owner.name, definition: profile })),
    { term: 'Team', definition: team },
  ]);
</script>

{#snippet profile(item: DescriptionListItem)}
  <a href={item.id}>Profile of {item.term}</a>
{/snippet}

{#snippet team()}
  <strong>Platform</strong>
{/snippet}

<DescriptionList {items} />
