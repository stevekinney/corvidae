<script lang="ts">
  import { SelectableRow } from '@lostgradient/selectable-row/components/selectable-row/index.ts';
  import ListDetail from './list-detail.svelte';
  import type { ListDetailProps } from './list-detail.types.ts';

  type Chat = { id: string; title: string; href?: string };

  type FixtureProps = Partial<
    Omit<ListDetailProps<Chat>, 'items' | 'key' | 'list' | 'detail' | 'listFooter'>
  > & {
    items?: Chat[];
    /** Draws a link to the archived chats as the list's footer. */
    withFooter?: boolean;
    /** Passes the detail's own `empty` content in place of the default message. */
    customEmpty?: boolean;
    /** Exposes selection changes for native browser activation assertions. */
    withSelectionCount?: boolean;
    /** Draws each row as a native disclosure, which holds the row's only control. */
    disclosureRows?: boolean;
  };

  const defaultItems: Chat[] = [
    { id: 'alpha', title: 'Alpha chat' },
    { id: 'beta', title: 'Beta chat' },
    { id: 'gamma', title: 'Gamma chat' },
  ];

  let {
    items = defaultItems,
    selectedKey = $bindable(null),
    withFooter = false,
    customEmpty = false,
    withSelectionCount = false,
    disclosureRows = false,
    onSelectedKeyChange,
    ...rest
  }: FixtureProps = $props();

  let selectionChanges = $state(0);
</script>

{#snippet archivedLink()}<a href="#archived">Archived chats</a>{/snippet}
{#snippet customEmptyDetail()}Custom empty detail{/snippet}

<ListDetail
  {items}
  key={(chat) => chat.id}
  label="Chats"
  bind:selectedKey
  onSelectedKeyChange={(next, change) => {
    selectionChanges += 1;
    onSelectedKeyChange?.(next, change);
  }}
  {...withFooter ? { listFooter: archivedLink } : {}}
  {...customEmpty ? { empty: customEmptyDetail } : {}}
  {...rest}
>
  {#snippet header()}
    <div class="list-detail-fixture-title-row">
      <h2>Chats</h2>
    </div>
    <input type="search" aria-label="Search chats" />
  {/snippet}
  {#snippet list(chat, row)}
    {#snippet title()}{chat.title}{/snippet}
    {#snippet trailingActions()}
      <button type="button" aria-label={`More actions for ${chat.title}`}>⋯</button>
    {/snippet}
    {#if disclosureRows}
      <li data-cinder-list-detail-key={chat.id}>
        <details>
          <summary>{chat.title}</summary>
          Inside
        </details>
      </li>
    {:else if chat.href !== undefined}
      <SelectableRow selected={row.selected} href={chat.href} {title} {trailingActions} />
    {:else}
      <SelectableRow
        selected={row.selected}
        selectedState="current"
        onclick={row.open}
        {title}
        {trailingActions}
      />
    {/if}
  {/snippet}
  {#snippet listEmpty()}No chats yet{/snippet}
  {#snippet detail(chat)}
    <h3>{chat.title} detail</h3>
  {/snippet}
</ListDetail>

{#if withSelectionCount}
  <output aria-label="Selection changes">{selectionChanges}</output>
{/if}

<style>
  .list-detail-fixture-title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--cinder-space-2);
  }
</style>
