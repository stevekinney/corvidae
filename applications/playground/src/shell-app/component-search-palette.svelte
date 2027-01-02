<script lang="ts">
  /*
   * The palette half of "Search components". Loaded on demand by
   * `component-search.svelte`, so its `CommandPalette` graph never rides in a
   * page's first transfer. Results come from the sidebar's own inventory, and
   * each item carries its canonical documentation URL as its value; selecting
   * one hands that URL to the single navigation seam.
   */
  import { Button, CommandItem, CommandPalette } from '@lostgradient/cinder';
  import { getNavigation, navigationContextKey } from '@lostgradient/velveteen/navigation';
  import { hasContext, tick } from 'svelte';

  import { catalogEntry, catalogSearchNames } from './component-catalog.ts';
  import { COMPONENT_SEARCH_LABEL } from './component-search-shortcut.ts';
  import { COMPONENT_SEARCH_EMPTY_TEXT, rankComponents } from './component-search.ts';

  type Props = {
    open: boolean;
    components: readonly string[];
    /** Where focus returns when the palette closes. */
    returnFocusTo: HTMLElement | null;
    /** Words typed for the first opening, as a search from another page hands them over. */
    initialQuery?: string | undefined;
  };

  let { open = $bindable(false), components, returnFocusTo, initialQuery }: Props = $props();

  let query = $state('');
  const searchable = $derived(catalogSearchNames(components));
  let seeded = false;

  // The palette clears its query as it opens, so the handed-over words go in after that.
  $effect(() => {
    if (!open || seeded || !initialQuery) return;
    seeded = true;
    const words = initialQuery;
    void tick().then(() => {
      if (open) query = words;
      return undefined;
    });
  });

  const goto = hasContext(navigationContextKey) ? getNavigation().goto : undefined;

  function select(href: string): void {
    open = false;
    if (goto === undefined) window.location.assign(href);
    else void goto(href);
  }
</script>

<CommandPalette
  bind:open
  bind:query
  label={COMPONENT_SEARCH_LABEL}
  placeholder="Component name or task"
  triggerRef={returnFocusTo}
>
  {#snippet items({ query })}
    {#each rankComponents(searchable, query) as result (result.name)}
      {@const entry = catalogEntry(result.name)}
      <CommandItem
        value={result.href}
        accessibleLabel={result.label}
        onSelect={() => select(result.href)}
      >
        <span class="search-result">
          <span>{result.label}</span>
          {#if entry !== undefined}<small>{entry.family.title}</small>{/if}
        </span>
      </CommandItem>
    {/each}
  {/snippet}

  {#snippet empty({ clear })}
    <div class="empty">
      <span>{COMPONENT_SEARCH_EMPTY_TEXT}</span>
      <Button variant="secondary" size="sm" label="Clear search" onclick={clear} />
    </div>
  {/snippet}
</CommandPalette>

<style>
  .search-result {
    display: grid;
  }

  .search-result small {
    color: var(--cinder-text-muted);
  }

  .empty {
    display: grid;
    justify-items: center;
    gap: var(--cinder-space-3);
  }
</style>
