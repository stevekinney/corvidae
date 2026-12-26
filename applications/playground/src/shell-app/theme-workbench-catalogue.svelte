<script lang="ts">
  /*
   * The token list: the workbench's start column. A category control (Foundations, Colors,
   * Components, and Source when the runtime has source-only tokens), a search field, the
   * Changed, Aliases and Recipes filters, then the tokens in sections by family (or by component),
   * one row each with its name and its draft value in the active color mode. A color token shows
   * a swatch; a changed token shows a dot and the shipped value in its accessible name. The path,
   * CSS property and type live in the editor, not here. Choosing a row selects the token; on a
   * phone it also opens the editor sheet.
   */
  import {
    Button,
    Chip,
    EmptyState,
    SearchField,
    Segment,
    SegmentedControl,
  } from '@lostgradient/cinder';
  import { onMount } from 'svelte';

  import { paletteIcon, showIcon } from './theme-action-icons.svelte';

  import {
    CATALOGUE_GROUPS,
    catalogueRowByPath,
    catalogueRows,
    describeValue,
    filterRows,
    filterRowsBy,
    NO_FILTERS,
    rowsForView,
    rowsInGroup,
    sectionsOf,
    startingSelection,
    type CatalogueGroupId,
    type CatalogueRow,
  } from './theme-builder-catalogue.ts';
  import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
  import { resolveDerivedColors } from './theme-derived-swatches.ts';
  import ThemeFindToggle from './theme-find-toggle.svelte';
  import { shippedSeed } from './theme-shipped-seed.ts';
  import type { WorkbenchLayout } from './theme-workbench-layout.ts';
  import type { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

  type Props = {
    workbench: ThemeWorkbenchState;
    layout: WorkbenchLayout;
    controller?: ThemeBuilderController | undefined;
  };
  let { workbench, layout, controller }: Props = $props();

  /* The server cannot know the width, so it renders both arrangements of the buttons and the
     stylesheet hides one; once mounted, the layout decides. */
  let mounted = $state(false);
  onMount(() => (mounted = true));
  const phone = $derived(layout === 'mobile' || !mounted);
  const wide = $derived(layout !== 'mobile' || !mounted);

  const offersPalette = $derived(workbench.groupId === 'semantic' || workbench.filters.color);
  /** An older theme that cannot update makes no palettes; the notice above says why. */
  const paletteBlocked = $derived(controller === undefined || controller.unfitChanges !== null);
  const searchPlaceholder = $derived.by(() => {
    if (!phone) return 'Name or CSS property';
    if (workbench.filters.color) return 'Search colors';
    const group = CATALOGUE_GROUPS.find(({ id }) => id === workbench.groupId);
    return `Search ${(group?.label ?? 'tokens').toLowerCase()}`;
  });

  const changed = $derived(controller?.changedPaths ?? new Set<string>());
  const rows = $derived(
    filterRowsBy(
      filterRows(rowsForView(workbench.groupId, workbench.filters), workbench.filter),
      workbench.filters,
      changed,
    ),
  );
  const sections = $derived(sectionsOf(rows));
  const groups = CATALOGUE_GROUPS.filter((group) => rowsInGroup(group.id).length > 0);
  // Plain words for the two kinds of row (UX audit C1): a copy reads "same as accent.text", a
  // derived color "from accent.solid". Short enough that Colors only keeps its count beside it.
  const FILTERS = [
    { id: 'changed', label: 'Changed' },
    { id: 'alias', label: 'Copies' },
    { id: 'recipe', label: 'Derived' },
  ] as const;
  const filtering = $derived(
    workbench.filter.trim() !== '' ||
      workbench.filters.changed ||
      workbench.filters.alias ||
      workbench.filters.recipe,
  );
  /** Only the search narrows the list, so that is all there is to clear. */
  const onlySearching = $derived(
    !workbench.filters.changed && !workbench.filters.alias && !workbench.filters.recipe,
  );

  let searchLabel = $state<HTMLElement | null>(null);

  /**
   * On a phone the box moves to the top of the screen as it is tapped: Safari's floating bar and
   * the keyboard covered it, with no room left to see what it found.
   */
  function revealSearch(): void {
    if (layout === 'mobile') searchLabel?.scrollIntoView({ block: 'start' });
  }

  /*
   * A filter that would empty the list is not offered. A pressed one stays usable, so it can
   * always be turned off again. A search also lists other categories, so it counts them too.
   */
  const filterPool = $derived(
    filterRows(
      workbench.filter.trim() === '' || workbench.filters.color
        ? rowsForView(workbench.groupId, workbench.filters)
        : catalogueRows,
      workbench.filter,
    ),
  );
  const offers = (id: (typeof FILTERS)[number]['id']): boolean =>
    workbench.filters[id] ||
    filterRowsBy(filterPool, { ...NO_FILTERS, [id]: true }, changed).length > 0;

  /*
   * Until the evaluator answers, a row shows Cinder's own value, built into the page, so the
   * list has values and swatches from the first paint (UX audit B1). A token you changed shows
   * Cinder's value for that moment, then yours.
   */
  const seed = $derived(shippedSeed(workbench.context));

  function draftOf(row: CatalogueRow): string | undefined {
    return controller?.draftValues.get(row.cssProperty) ?? seed.get(row.cssProperty);
  }

  function shippedOf(row: CatalogueRow): string | undefined {
    return controller?.shippedValues.get(row.cssProperty) ?? seed.get(row.cssProperty);
  }

  /*
   * A derived color’s swatch: what it resolves to in the theme, read in the browser once the
   * page starts (UX audit B2). The row’s text still names the tokens it comes from.
   */
  let resolver = $state<HTMLElement>();
  let derivedColors = $state.raw<ReadonlyMap<string, string>>(new Map());

  function swatchOf(row: CatalogueRow, value: string | undefined): string | undefined {
    return isLiteralColor(value) ? value : derivedColors.get(row.cssProperty);
  }

  function isLiteralColor(value: string | undefined): value is string {
    return value !== undefined && !value.includes('var(');
  }

  function isChanged(row: CatalogueRow): boolean {
    return changed.has(row.path);
  }

  const groupLabel = (id: CatalogueGroupId): string =>
    groups.find((group) => group.id === id)?.label ?? id;

  /**
   * A search's matches in the other categories, listed under this one's (UX audit B11): a
   * search used to cover only the open tab and say how many matched elsewhere.
   */
  const elsewhere = $derived.by(() => {
    if (workbench.filter.trim() === '' || workbench.filters.color) return [];
    return groups
      .filter((group) => group.id !== workbench.groupId)
      .flatMap((group) =>
        sectionsOf(
          filterRowsBy(
            filterRows(rowsInGroup(group.id), workbench.filter),
            workbench.filters,
            changed,
          ),
        ).map((section) => ({
          ...section,
          id: `${group.id}-${section.id}`,
          label: `${group.label}: ${section.label}`,
        })),
      );
  });
  /** Every row the list shows, in order: this category's matches, then the others'. */
  const shownSections = $derived([
    ...sections.map((section) => ({ ...section, other: false })),
    ...elsewhere.map((section) => ({ ...section, other: true })),
  ]);
  const shownRows = $derived(
    shownSections.flatMap((section) => section.rows.map((entry) => entry.row)),
  );
  $effect(() => {
    const host = resolver;
    if (host === undefined) return;
    const draft = controller?.draftValues;
    const values = draft !== undefined && draft.size > 0 ? draft : seed;
    const properties = shownRows
      .filter((row) => row.type === 'color')
      .map((row) => row.cssProperty);
    const colorScheme = workbench.context.colorMode;
    // Batch the initial computed-style reads with the list's first layout. A newer
    // draft or filter cancels the old measurement before it can replace the swatches.
    const frame = requestAnimationFrame(() => {
      // Each read gets an element that has never had a style: Safari kept answering for a
      // restyled one with the colors it computed before the accent changed. Its color scheme is
      // the preview's, so a `light-dark()` value reads in the mode on screen.
      const scratch = host.ownerDocument.createElement('div');
      host.style.colorScheme = colorScheme;
      host.replaceChildren(scratch);
      derivedColors = resolveDerivedColors(scratch, values, properties);
    });
    return () => cancelAnimationFrame(frame);
  });
  const tabStopPath = $derived(
    shownRows.some((row) => row.path === workbench.selectedTokenPath)
      ? workbench.selectedTokenPath
      : (shownRows[0]?.path ?? null),
  );

  // Only the `?filter=color` link turns Colors only on. Once it has been on, its chip stays, unpressed
  // after it is turned off: removing the chip would drop keyboard focus to the page, and the chip is
  // the only way to turn the filter back on.
  let colorsOnlyOffered = $state(false);
  $effect.pre(() => {
    if (workbench.filters.color) colorsOnlyOffered = true;
  });

  // Colors only lists the colors of every category together, which is why its tabs are gone and
  // its count is larger than the Colors tab's; the count says so, briefly enough to stay on the
  // filters' row. A search counts every row it lists, other categories' matches included.
  const countText = $derived(
    workbench.filters.color
      ? `${rows.length} ${rows.length === 1 ? 'color' : 'colors'}, every category`
      : `${shownRows.length} ${shownRows.length === 1 ? 'token' : 'tokens'}`,
  );

  const START = startingSelection();

  /** Select the brand color in its own category and open the editor sheet on it. */
  function startHere(): void {
    if (START.path === null) return;
    workbench.setFilter('');
    workbench.selectGroup(START.group);
    workbench.selectToken(START.path);
    workbench.openEditorSheet();
  }

  /** On a phone this button is out of reach while the palette is open, so it only opens. */
  function togglePalette(): void {
    if (layout === 'mobile') {
      workbench.openPalette();
      workbench.openEditorSheet();
    } else if (workbench.paletteOpen) workbench.paletteOpen = false;
    else workbench.openPalette();
  }

  /** Select a row; one from another category also opens that category, search and all. */
  function choose(row: CatalogueRow): void {
    workbench.selectToken(row.path);
    if (row.group !== workbench.groupId && !workbench.filters.color)
      workbench.selectGroup(row.group);
    if (layout === 'mobile') workbench.openEditorSheet();
  }

  function clearFilters(): void {
    workbench.setFilter('');
    workbench.setFilters({ ...workbench.filters, changed: false, alias: false, recipe: false });
  }

  /*
   * Roving focus: the rows are one tab stop, and the arrow keys, Home, and End move between
   * them across sections. Selection follows the focus, so the row with the ring is the one the
   * editor shows (UX audit B14). It stays in the open category: a match listed from another
   * category is chosen with Enter, which also opens that category.
   */
  function rovingFocus(container: HTMLElement): () => void {
    const onKeydown = (event: KeyboardEvent): void => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const buttons = [...container.querySelectorAll<HTMLButtonElement>('[data-token-row-button]')];
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (current === -1) return;
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? buttons.length - 1
            : Math.min(buttons.length - 1, Math.max(0, current + step));
      const target = buttons[next];
      if (target === undefined) return;
      target.focus();
      const path = target.dataset['tokenPath'];
      const inView =
        workbench.filters.color || catalogueRowByPath(path ?? null)?.group === workbench.groupId;
      if (path !== undefined && inView) workbench.selectToken(path);
    };
    container.addEventListener('keydown', onKeydown);
    return () => container.removeEventListener('keydown', onKeydown);
  }

  /** One thing at a time: the notice of an update comes first, and this once it is dismissed. */
  const offersStart = $derived(
    START.path !== null && !changed.has(START.path) && controller?.baseNotice?.kind !== 'updated',
  );

  /**
   * Keep the selected row in view when the selection moves from elsewhere (a finding, a follow,
   * a category switch). The first reveal waits a frame for the columns to settle and centres the
   * row, so the token the builder opens on is in view; later ones scroll only as far as needed,
   * so clicking a visible row never moves the list.
   */
  function revealSelected(container: HTMLElement, block: 'nearest' | 'center'): void {
    const path = workbench.selectedTokenPath;
    if (path === null) return;
    const row = container.querySelector<HTMLElement>(`[data-token-path="${CSS.escape(path)}"]`);
    if (row === null) return;
    if (block === 'nearest') {
      row.scrollIntoView({ block });
      return;
    }
    // Within the list's own scroll box only. On a phone the list is not one, and scrolling the
    // page there would carry the app bar out of view on arrival.
    if (container.scrollHeight <= container.clientHeight) return;
    const top = container.getBoundingClientRect().top - container.scrollTop;
    const offset = row.getBoundingClientRect().top - top;
    // Open on the row's family, its heading at the top, when the row then shows; a centred row
    // would leave the row above it half under the sticky heading.
    const family = row.closest<HTMLElement>('.family');
    const familyOffset = family === null ? undefined : family.getBoundingClientRect().top - top;
    if (
      familyOffset !== undefined &&
      offset + row.offsetHeight - familyOffset <= container.clientHeight
    ) {
      container.scrollTop = familyOffset;
      return;
    }
    container.scrollTop = offset - (container.clientHeight - row.offsetHeight) / 2;
    // Centred, a row can still straddle the stuck heading's lower edge; move down just enough
    // that the first row starts below it.
    const listTop = container.getBoundingClientRect().top;
    const heading = [...container.querySelectorAll<HTMLElement>('.family > h3')].find(
      (candidate) => Math.abs(candidate.getBoundingClientRect().top - listTop) < 1,
    );
    if (heading === undefined) return;
    const band = heading.getBoundingClientRect().bottom;
    const straddling = [...container.querySelectorAll<HTMLElement>('[data-token-path]')].find(
      (candidate) => {
        const box = candidate.getBoundingClientRect();
        return box.top < band - 1 && box.bottom > band + 1;
      },
    );
    if (straddling !== undefined) {
      container.scrollTop -= band - straddling.getBoundingClientRect().top;
    }
  }

  // `bind:this` resets this to null when the list unmounts (an empty search), not undefined.
  let listElement: HTMLElement | null | undefined = $state();
  // Undefined until the first reveal; afterwards the path last revealed, so a list that only
  // re-renders (the draft loading, a filter) never scrolls anything.
  let revealedPath: string | null | undefined;
  $effect(() => {
    const path = workbench.selectedTokenPath;
    void rows;
    const container = listElement;
    if (!container) return;
    if (revealedPath === undefined) {
      revealedPath = path;
      // Not cancelled when the effect re-runs: the first centring must still happen.
      requestAnimationFrame(() => revealSelected(container, 'center'));
      return;
    }
    if (path === revealedPath) return;
    revealedPath = path;
    revealSelected(container, 'nearest');
  });
</script>

<section class="tokens" aria-labelledby="catalogue-heading" data-layout={layout}>
  <h2 id="catalogue-heading" class="sr-only">Tokens</h2>
  <div class="tokens__controls">
    <!-- A phone shows the list before any editor, so it says where to begin until the first
         change. Wider screens open the editor on the brand color with the same words, so a media
         query hides it there: the server does not know the width, and renders it for a phone, so
         loading moves nothing. It stays until the theme has a brand color of its own, which the
         stored draft says, so a reload does not bring it back. -->
    {#if offersStart}
      <div class="tokens__start" data-testid="start-brand-color">
        <p>
          Start with your brand color: it is on primary buttons, checked boxes and selected tabs.
        </p>
        <Button
          variant="secondary"
          size="sm"
          label="Edit the brand color"
          leadingIcon={showIcon}
          disabled={controller === undefined}
          onclick={startHere}
        />
      </div>
    {/if}
    {#if !workbench.filters.color}
      <!-- On a phone the finder's bar lies over whatever comes first under the preview. -->
      <div class="tokens__categories" inert={phone && workbench.picking && !offersStart}>
        <SegmentedControl
          id="theme-builder-token-categories"
          label="Token categories"
          labelVisible={false}
          selectionMode="single"
          fullWidth
          size="sm"
          value={workbench.groupId}
          onValueChange={(next) => workbench.selectGroup(next as CatalogueGroupId)}
        >
          {#each groups as group (group.id)}
            <Segment value={group.id}>{group.label}</Segment>
          {/each}
        </SegmentedControl>
      </div>
    {/if}
    <label
      bind:this={searchLabel}
      id="theme-builder-token-filter-label"
      class="tokens__search-label"
      for="theme-builder-token-filter">Search tokens</label
    >
    <div class="tokens__search">
      <SearchField
        id="theme-builder-token-filter"
        aria-labelledby="theme-builder-token-filter-label"
        placeholder={searchPlaceholder}
        size="sm"
        autocomplete="off"
        autocorrect="off"
        autocapitalize="off"
        spellcheck={false}
        value={workbench.filter}
        onValueChange={(next) => workbench.setFilter(next)}
        onfocus={revealSearch}
      />
      {#if phone}
        <div class="tokens__phone">
          <ThemeFindToggle {workbench} iconOnly />
          {#if offersPalette}
            <Button
              iconOnly
              label="Create palette"
              title="Create palette"
              variant="secondary"
              disabled={paletteBlocked}
              onclick={togglePalette}
            >
              {@render paletteIcon()}
            </Button>
          {/if}
        </div>
      {/if}
    </div>
    <!-- Colors only comes last, beside the count it narrows, so a narrow column wraps the pair
         together instead of stranding one filter beside the count. -->
    <div class="tokens__filters" role="group" aria-label="Filters">
      {#each FILTERS as filter (filter.id)}
        <Chip
          mode="toggle"
          label={filter.label}
          pressed={workbench.filters[filter.id]}
          disabled={!offers(filter.id)}
          onPressedChange={(pressed) =>
            workbench.setFilters({ ...workbench.filters, [filter.id]: pressed })}
        />
      {/each}
      {#if colorsOnlyOffered}
        <Chip
          mode="toggle"
          label="Colors only"
          pressed={workbench.filters.color}
          onPressedChange={(pressed) =>
            workbench.setFilters({ ...workbench.filters, color: pressed })}
        />
      {/if}
      <span class="tokens__count" aria-live="polite" data-testid="catalogue-count">
        {countText}
      </span>
    </div>
    <!-- Rendered before the controller arrives, disabled, so the list below it never moves down
         when the page finishes loading. -->
    {#if wide && offersPalette}
      <div class="tokens__wide">
        <Button
          variant="secondary"
          size="sm"
          disabled={paletteBlocked}
          aria-expanded={workbench.paletteOpen}
          onclick={togglePalette}
          leadingIcon={paletteIcon}
          label={workbench.paletteOpen ? 'Close palette' : 'Create palette'}
        />
      </div>
    {/if}
  </div>

  {#if shownRows.length === 0}
    <div class="tokens__empty">
      {#if filtering}
        <EmptyState
          kind="filtered"
          title="No tokens match"
          description={onlySearching
            ? 'Try another name, or clear the search.'
            : 'Try another name, or clear the search and filters.'}
          onClearFilters={clearFilters}
          {...onlySearching ? { clearFiltersLabel: 'Clear search' } : {}}
        />
      {:else}
        <EmptyState
          kind="not-found"
          title="No tokens here yet"
          description="Source-only tokens appear here once the token runtime is available."
        />
      {/if}
    </div>
  {:else}
    <div
      class="tokens__list"
      class:starting={controller === undefined}
      data-scroll-region="catalogue"
      bind:this={listElement}
      {@attach rovingFocus}
    >
      {#if rows.length === 0}
        <p class="tokens__none" role="status">
          Nothing in {groupLabel(workbench.groupId)} matches; these are in other categories.
        </p>
      {/if}
      {#each shownSections as section, index (section.id)}
        {#if section.other && !shownSections[index - 1]?.other && rows.length > 0}
          <p class="tokens__none" role="status">Also in other categories:</p>
        {/if}
        <section class="family" aria-labelledby={`token-family-${section.id}`}>
          <h3 id={`token-family-${section.id}`}>{section.label}</h3>
          <ul style:--row-count={section.rows.length}>
            {#each section.rows as entry (entry.row.path)}
              {@const row = entry.row}
              {@const value = draftOf(row)}
              {@const rowChanged = isChanged(row)}
              <li>
                <button
                  type="button"
                  class="row"
                  class:row--changed={rowChanged}
                  data-token-row-button
                  data-token-path={row.path}
                  tabindex={row.path === tabStopPath ? 0 : -1}
                  aria-current={row.path === workbench.selectedTokenPath ? 'true' : undefined}
                  aria-label={`${row.name}${rowChanged ? ', changed' : ''}`}
                  aria-describedby={`token-value-${row.path.replaceAll('.', '-')}`}
                  onclick={() => choose(row)}
                >
                  <span class="row__name">{entry.label}</span>
                  <span class="row__value" id={`token-value-${row.path.replaceAll('.', '-')}`}>
                    {#if row.type === 'color'}
                      {@const swatch = swatchOf(row, value)}
                      <!--
                        A value that reads another property is drawn as the theme resolves it,
                        never against this page's own tokens.
                      -->
                      <span
                        class="row__swatch"
                        style:--swatch={swatch}
                        data-empty={swatch === undefined ? 'true' : undefined}
                        aria-hidden="true"
                      ></span>
                    {/if}
                    <!-- A derived color names the tokens it comes from; the editor shows the
                         full expression. -->
                    <span class="row__text" data-testid="row-value"
                      >{#if row.type === 'shadow' && value !== undefined}{#each describeValue(value).split(/(?<=,)\s+(?![^(]*\))/) as layer, at (at)}{at ===
                          0
                            ? ''
                            : ' '}<span class="row__layer">{layer}</span>{/each}{:else}{value ===
                        undefined
                          ? '…'
                          : describeValue(value)}{/if}</span
                    >
                    {#if rowChanged && shippedOf(row) !== undefined && shippedOf(row) !== value}
                      <span class="sr-only">, shipped value {shippedOf(row)}</span>
                    {/if}
                  </span>
                </button>
              </li>
            {/each}
          </ul>
        </section>
      {/each}
    </div>
  {/if}
  <!-- Holds the theme's values while derived swatches are read; never shown. -->
  <div class="resolver" bind:this={resolver} aria-hidden="true"></div>
</section>

<style>
  /* Rendered, though never seen: an element taken out of rendering may keep stale styles. */
  .resolver {
    position: absolute;
    inline-size: 0;
    block-size: 0;
    overflow: hidden;
    visibility: hidden;
  }
  .tokens {
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
    grid-template-columns: minmax(0, 1fr);
    min-width: 0;
    min-height: 0;
  }
  .tokens__controls {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
    padding: 12px var(--theme-edge, 12px);
    border-block-end: 1px solid var(--cinder-border);
  }
  .tokens__controls > :global(*) {
    min-width: 0;
  }
  .tokens__search-label {
    font-size: var(--cinder-text-xs);
    font-weight: var(--cinder-font-medium);
    color: var(--cinder-text-muted);
  }
  .tokens__search {
    display: flex;
    gap: 8px;
  }
  .tokens__search > :global(:first-child) {
    flex: 1 1 0;
    min-width: 0;
  }
  .tokens__categories {
    display: contents;
  }
  .tokens__phone {
    display: none;
  }
  .tokens__wide {
    display: grid;
  }
  .tokens__start {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    padding-block-end: 8px;
    border-block-end: 1px solid var(--cinder-border);
  }
  .tokens__start p {
    flex: 1 1 14rem;
    margin: 0;
    font-size: var(--cinder-text-sm);
    line-height: var(--cinder-leading-relaxed);
  }
  @media (min-width: 768px) {
    /* Give the list a scrollable row even when enlarged controls fill the column. */
    .tokens {
      grid-template-rows: auto minmax(7rem, 1fr);
      overflow: auto;
    }
    .tokens__start {
      display: none;
    }
  }
  .tokens__filters {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    /* A narrow list has room for the chips and the count in one line, and no more. */
    gap: 6px 4px;
  }
  .tokens__count {
    flex: 1 1 auto;
    white-space: nowrap;
    text-align: end;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-xs);
  }
  .tokens__none {
    margin: 0;
    padding: 10px var(--theme-edge, 12px) 0;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }
  .tokens__empty {
    display: grid;
    /* The empty state sits at the top of a tall column; stretched rows made its button an oval. */
    align-content: start;
    justify-items: center;
    gap: 8px;
    padding: 16px var(--theme-edge, 12px);
  }
  /*
   * The list positions its visually hidden text. Without a containing block of its own, each
   * hidden span sat against the page, made the document taller than the screen, and let a
   * scroll into view move the whole page and carry the app bar off the top.
   */
  .tokens__list {
    position: relative;
    min-height: 0;
    overflow: auto;
    padding-block-end: 12px;
  }
  /* On the layout module's phone breakpoint, so the server-rendered first paint is already right. */
  @media (max-width: 767.98px) {
    /* With one match left the page must still be tall enough to hold the search box at the top. */
    .tokens {
      min-block-size: 100svh;
    }
    .tokens__phone {
      display: flex;
      flex: none;
      gap: 8px;
    }
    .tokens__wide {
      display: none;
    }
    /* The field's own words say what it searches, so the label is for assistive technology. */
    .tokens__search-label {
      block-size: 1px;
      margin-block-end: -9px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
      scroll-margin-block-start: calc(var(--theme-pinned-preview, 0px) + 12px);
    }
    /* A phone scrolls the page, not a box inside it. */
    .tokens .tokens__list {
      overflow: visible;
    }
    /* There the preview strip is pinned, so family headings stick under it. */
    .tokens .family h3 {
      inset-block-start: var(--theme-pinned-preview, 0px);
    }
    .tokens .row {
      scroll-margin-block-start: calc(var(--theme-pinned-preview, 0px) + 2.5rem);
    }
  }
  .family h3 {
    position: sticky;
    inset-block-start: 0;
    z-index: 1;
    margin: 0;
    padding: 10px var(--theme-edge, 12px) 4px;
    background: var(--cinder-surface-raised);
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-xs);
    font-weight: var(--cinder-font-semibold);
  }
  /* Defer offscreen groups for the first paint only. Once the editor starts or a row
     takes focus, use measured heights so a jump to another group stays in view. */
  .tokens__list.starting:not(:focus-within) .family ul {
    content-visibility: auto;
    contain-intrinsic-block-size: auto calc(var(--row-count) * 3.25rem);
  }
  .family ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 2px 12px;
    width: 100%;
    min-height: 2rem;
    /* Room for the sticky family heading, so a row scrolled to the top is not hidden under it. */
    scroll-margin-block-start: 2.5rem;
    padding: 4px var(--theme-edge, 12px);
    border: 0;
    border-radius: 0;
    background: transparent;
    color: var(--cinder-text-default);
    font: inherit;
    font-size: var(--cinder-text-sm);
    text-align: start;
    cursor: pointer;
  }
  @media (hover: hover) {
    .row:hover {
      background: var(--cinder-surface-hover);
    }
  }
  /* The selected row carries a weight as well as a fill, so it never relies on color. */
  .row[aria-current='true'] {
    background: var(--cinder-surface-inset);
    font-weight: var(--cinder-font-semibold);
  }
  .row:focus-visible {
    /* Like a tab at the end of a strip, a row can sit flush with the scrolling edge. */
    outline: var(--cinder-ring-width) solid transparent;
    outline-offset: calc(var(--cinder-ring-width) * -1);
    box-shadow: inset 0 0 0 var(--cinder-ring-width) var(--cinder-ring-color);
  }
  /* The name keeps the room it needs; the value takes the rest of the row, not a fixed share. */
  .row__name {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 6px;
    max-width: 60%;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .row--changed .row__name::after {
    content: '';
    flex: none;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--cinder-accent-solid);
  }
  .row__value {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 0 1 auto;
    color: var(--cinder-text-muted);
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-xs);
    font-weight: var(--cinder-font-normal);
  }
  /*
   * A value is never cut short: a long one (a shadow, a font stack, a value at 200% text) drops
   * under the name and wraps there, so every character stays on screen (WCAG 1.4.4).
   */
  .row__text {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  /* One shadow layer to a line, so no layer's numbers run into the next one's. */
  .row__layer {
    display: block;
  }
  /*
   * A color's value is short words or one literal, and cutting it drops the part that tells
   * colors apart (a hue, the second token of a mix). Every color row puts its swatch and value
   * under the name, at the same edge, so no value is cut and every row has the same shape.
   */
  .row:has(.row__swatch) {
    flex-direction: column;
    align-items: stretch;
    gap: 2px;
    padding-block: 6px;
  }
  .row:has(.row__swatch) .row__name {
    max-width: none;
  }
  .row__swatch {
    flex: none;
    width: 14px;
    height: 14px;
    border: 1px solid var(--cinder-border);
    background:
      linear-gradient(var(--swatch), var(--swatch)),
      repeating-conic-gradient(var(--cinder-checker-tile) 0 25%, var(--cinder-checker-base) 0 50%) 0
        0 / 6px 6px;
  }
  /* A derived color keeps the column aligned but draws nothing it cannot resolve. */
  .row__swatch[data-empty='true'] {
    border-style: dashed;
    background: none;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  /*
   * A changed row's hidden "shipped value" words sit over the value they describe. Left at their
   * static place they hung below it, so the row's text read as sitting off its centre. The
   * sticky family heading stays above the rows through its own stacking order.
   */
  .row__value {
    position: relative;
  }
  .row__value > .sr-only {
    inset-block-start: 0;
    inset-inline-start: 0;
  }
  @media (forced-colors: active) {
    .row:focus-visible {
      outline: var(--cinder-ring-width) solid ButtonText;
    }
    /* The fill collapses to Canvas here, as it does on Cinder's own selected rows. */
    .row[aria-current='true'] {
      forced-color-adjust: none;
      background: SelectedItem;
      color: SelectedItemText;
    }
    .row[aria-current='true'] * {
      color: inherit;
    }
  }
</style>
