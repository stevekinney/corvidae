<script lang="ts" module>
  export type {
    ListDetailListBodyContext,
    ListDetailProps,
    ListDetailRowContext,
    ListDetailSelectionChange,
    ListDetailSelectionLocation,
    ListDetailStorage,
  } from './list-detail.types.ts';
</script>

<script lang="ts" generics="T">
  // The list's own icons, never the application sidebar's panel icons beside it (COR-2438).
  import ChevronsLeft from '@lucide/svelte/icons/chevrons-left';
  import ChevronsRight from '@lucide/svelte/icons/chevrons-right';
  import { tick, untrack } from 'svelte';

  import { overflowFadeEdges } from '@lostgradient/foundation/utilities/attachments.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { useReducedMotion } from '@lostgradient/foundation/utilities/use-reduced-motion.svelte.ts';
  import { useResizeObserver } from '@lostgradient/foundation/utilities/use-resize-observer.svelte.ts';
  import { Button } from '@lostgradient/button/components/button/index.ts';
  import { DataList } from '@lostgradient/data-list/components/data-list/index.ts';
  import { EmptyState } from '@lostgradient/empty-state/components/empty-state/index.ts';
  import { ChevronLeft } from '@lostgradient/foundation/components/icons/index.ts';
  import { ResizablePanels } from '@lostgradient/resizable-panels/components/resizable-panels/index.ts';
  import { Skeleton } from '@lostgradient/skeleton/components/skeleton/index.ts';
  import type {
    ResizablePanelDefinition,
    ResizablePanelsResizeEvent,
  } from '@lostgradient/resizable-panels/components/resizable-panels/index.ts';
  import {
    createBrowserSelectionLocation,
    clampListWidth,
    DETAIL_PANE_MINIMUM_WIDTH,
    LIST_PANE_MINIMUM_WIDTH,
    moveCursor,
    ownsTypedKeys,
    readStoredListCollapsed,
    readStoredListWidth,
    resolveStorage,
    writeStoredListCollapsed,
    writeStoredListWidth,
  } from './list-detail-state.ts';
  import CompactActions from '@lostgradient/foundation/_internal/compact-actions.svelte';
  import { Tooltip } from '@lostgradient/tooltip/components/tooltip/index.ts';
  import { LIST_DETAIL_SHORTCUTS } from './list-detail.constants.ts';
  import type { ListDetailProps, ListDetailSelectionChange } from './list-detail.types.ts';
  import '@lostgradient/foundation/components/_scroll-fade.css';
  import './list-detail.css';

  // The region declares the keys it handles from the same list an application's shortcut map reads.
  const LIST_DETAIL_KEY_SHORTCUTS = LIST_DETAIL_SHORTCUTS.map((shortcut) =>
    shortcut.keys.join('+'),
  ).join(' ');

  let {
    items,
    key,
    label,
    list,
    listBody,
    groupBy,
    loading = false,
    loadingRows = 5,
    loadingLabel = 'Loading',
    onLoadingCancel,
    detail,
    empty,
    listEmpty,
    listFooter,
    header,
    compactActions = true,
    openFirst = false,
    reopenFirst = true,
    notFound,
    notFoundTitle = 'Not found',
    notFoundDescription = 'This item is not in the list. It may have been removed.',
    selectedKey = $bindable(null),
    onSelectedKeyChange,
    selectionParameter = 'selected',
    selectionLocation,
    storageKey,
    storage,
    pushBelow = 600,
    stackBelow = 0,
    defaultListWidth = 280,
    maximumListWidth = 560,
    flushDetail = false,
    flushList = false,
    squareFrame = false,
    listCollapsible = false,
    listCollapsed = $bindable(false),
    collapseListLabel = 'Hide list',
    expandListLabel = 'Show list',
    backLabel = 'Back',
    backVisible = true,
    detailLabel = 'Details',
    emptyTitle = 'Nothing selected',
    emptyDescription = 'Choose an item from the list to see it here.',
    class: className,
    ...rest
  }: ListDetailProps<T> = $props();

  // A row is an `<li>` ListDetail draws, or any element a `listBody` draws that carries the row's
  // key in `data-cinder-row-id` (a DataTable row does).
  const ROW_KEY_ATTRIBUTES = ['data-cinder-list-detail-key', 'data-cinder-row-id'] as const;
  const ROW_SELECTOR = ROW_KEY_ATTRIBUTES.map((attribute) => `[${attribute}]`).join(', ');
  // How long the placeholder waits before it appears, so a fast load never flickers.
  const LOADING_DELAY_MILLISECONDS = 300;
  // How long a load runs before the placeholder says it is taking longer than usual.
  const STILL_LOADING_MILLISECONDS = 10_000;

  function rowKeyAttribute(row: Element): string | null {
    for (const attribute of ROW_KEY_ATTRIBUTES) {
      const value = row.getAttribute(attribute);
      if (value !== null) return value;
    }
    return null;
  }

  const reducedMotion = useReducedMotion();
  let rootElement: HTMLDivElement | undefined = $state();
  let rootWidth = $state(0);
  let activeKey = $state<string | null>(null);

  const keys = $derived(items.map((item) => key(item)));
  // An entry, not the item, so an item that is itself `undefined` is still found.
  const selectedEntry = $derived.by(() => {
    const index = selectedKey === null ? -1 : keys.indexOf(selectedKey);
    return index === -1 ? undefined : { item: items[index] as T };
  });
  const showsDetail = $derived(selectedEntry !== undefined || (openFirst && selectedKey !== null));
  // An unmeasured root (the server, the first paint) is treated as wide, so the stacked layout
  // never flashes before the width is known.
  const narrow = $derived(rootWidth > 0 && rootWidth < pushBelow);
  // Wide enough to show both panes, too narrow to put them side by side: the detail sits under the list.
  const below = $derived(!narrow && rootWidth > 0 && rootWidth < stackBelow);

  // A hidden list is remembered beside the divider, and the remembered choice wins on mount.
  untrack(() => {
    if (!listCollapsible) return;
    const stored = readStoredListCollapsed(resolveStorage(storage), storageKey);
    if (stored !== null) listCollapsed = stored;
  });
  // The toggle is drawn whenever the panes sit side by side and the list can be hidden, with or
  // without an open item. While the list shows it is a handle on the divider, inside the list pane
  // (COR-2438: never in the header beside its title or its "+"); while the list is hidden it is at
  // the top of the rail. One pane at a time has nothing to hide. Hiding the list with nothing open
  // leaves the detail's empty state, with the way back on the rail.
  const toggleShown = $derived(listCollapsible && !narrow);
  const collapsed = $derived(toggleShown && listCollapsed);
  // Rows that scroll in their own pane fade out under the header. A stacked list scrolls with the
  // page, and a `listBody` (a table) can hold a sticky heading of its own, which a fade would cover.
  const headerFade = $derived(header !== undefined && listBody === undefined && !narrow && !below);
  const markHeaderFade = overflowFadeEdges('block');
  // The list pane's size, which places the handle on the divider as the divider is dragged.
  let listPaneWidth = $state(0);
  // The Hide handle floats over the list's rows only in the side-by-side layout; the rows keep
  // their text clear of it while it is drawn, at every list width (see list-detail.css).
  const handleInset = $derived(toggleShown && !below && !collapsed);
  let listPaneHeight = $state(0);

  /** Hides or shows the list, remembers it, and moves focus to the toggle, which has moved. */
  async function setListCollapsed(next: boolean): Promise<void> {
    listCollapsed = next;
    writeStoredListCollapsed(resolveStorage(storage), storageKey, next);
    await tick();
    rootElement?.querySelector<HTMLElement>('.cinder-list-detail__list-toggle')?.focus();
  }

  // The divider starts where it was left. This is read when the panels mount, not on every render:
  // later drags are the person's, not a prop's, so a new `defaultListWidth` does not move a divider
  // that is already placed, and changing it while mounted would reset the layout mid-drag.
  let initialListWidth = $state(
    untrack(() =>
      clampListWidth(
        readStoredListWidth(resolveStorage(storage), storageKey, maximumListWidth) ??
          defaultListWidth,
        maximumListWidth,
      ),
    ),
  );
  // The last width the person dragged to, for a remount when there is no storage to read it from.
  let draggedListWidth: number | null = null;
  let wasNarrow = false;
  // Narrowing unmounts the panels and widening mounts new ones, which start from
  // `initialListWidth`, so refresh it from where the divider was left before they do.
  $effect.pre(() => {
    const isNarrow = narrow;
    untrack(() => {
      if (wasNarrow && !isNarrow) {
        const stored = readStoredListWidth(resolveStorage(storage), storageKey, maximumListWidth);
        const width = stored ?? draggedListWidth;
        if (width !== null) initialListWidth = clampListWidth(width, maximumListWidth);
      }
      wasNarrow = isNarrow;
    });
  });
  const panes = $derived<ResizablePanelDefinition[]>([
    {
      id: 'list',
      label,
      defaultSize: { value: initialListWidth, unit: 'px' },
      minSize: { value: LIST_PANE_MINIMUM_WIDTH, unit: 'px' },
      maxSize: { value: Math.max(maximumListWidth, LIST_PANE_MINIMUM_WIDTH), unit: 'px' },
    },
    {
      id: 'detail',
      label: detailLabel,
      // Zero, so the detail asks for only its minimum and takes whatever the list leaves. Without a
      // default it would ask for an equal share, and a list wider than half the container would be
      // squeezed to make room for it.
      defaultSize: { value: 0, unit: 'px' },
      minSize: { value: DETAIL_PANE_MINIMUM_WIDTH, unit: 'px' },
    },
  ]);

  function measureRoot(): void {
    if (rootElement) rootWidth = rootElement.getBoundingClientRect().width;
  }

  const resizeAttachment = useResizeObserver(() => {
    measureRoot();
  });

  $effect(() => {
    if (rootElement) measureRoot();
  });

  function commitLayout(event: ResizablePanelsResizeEvent): void {
    // A rebase is the container changing size, not the person moving the divider.
    if (event.reason === 'rebase') return;
    const listSize = event.sizes.find((size) => size.id === 'list');
    if (!listSize) return;
    draggedListWidth = listSize.pixelSize;
    writeStoredListWidth(resolveStorage(storage), storageKey, listSize.pixelSize);
  }

  // The selection and the URL. On the first run an empty selection is filled from the URL, while an
  // explicit one is kept and written to it; after that the URL follows the selection, and only when
  // it differs, so a reload lands where it left.
  let urlReady = false;
  $effect(() => {
    const parameter = selectionParameter;
    const current = selectedKey;
    if (parameter === null) return;
    const location = selectionLocation ?? createBrowserSelectionLocation();
    if (!urlReady) {
      urlReady = true;
      if (current === null) {
        const fromUrl = location.read(parameter);
        if (fromUrl === null || fromUrl === '') return;
        untrack(() => {
          selectedKey = fromUrl;
          activeKey = fromUrl;
          onSelectedKeyChange?.(fromUrl, { automatic: false });
        });
        return;
      }
    }
    if (location.read(parameter) !== current) location.write(parameter, current);
  });

  // The open key the list last showed. An open key the list has shown and no longer does left it (a
  // filter hid it); one it never showed is a link to something that is not there.
  let shownKey: string | null = null;
  $effect(() => {
    const current = selectedKey;
    if (current !== null && keys.includes(current)) shownKey = current;
  });

  // With `openFirst`, an empty selection beside a list becomes the first item drawn, once the width
  // is known to be wide; an open item the list stops showing gives way to the new first one, or to
  // nothing when the list is empty. It follows the effect above, so a key the URL names has been
  // read by then, and a key the list never showed is left open, for its not-found detail.
  $effect(() => {
    if (!openFirst || loading || narrow || below || rootWidth === 0) return;
    const current = selectedKey;
    const listed = keys;
    untrack(() => {
      if (current !== null) {
        if (listed.includes(current)) return;
        if (!reopenFirst || shownKey !== current) return;
      }
      setSelection(firstDrawnKey(listed), true);
    });
  });

  /** The key of the first row on screen, which a table that sorts its own rows decides, else the first item's. */
  function firstDrawnKey(listed: readonly string[]): string | null {
    for (const row of rowElements()) {
      const rowKey = rowKeyAttribute(row);
      if (rowKey !== null && listed.includes(rowKey)) return rowKey;
    }
    return listed[0] ?? null;
  }

  function rowElements(): HTMLElement[] {
    return rootElement ? [...rootElement.querySelectorAll<HTMLElement>(ROW_SELECTOR)] : [];
  }

  function rowElementFor(rowKey: string): HTMLElement | undefined {
    return rowElements().find((row) => rowKeyAttribute(row) === rowKey);
  }

  function rowKeyOf(target: EventTarget | null): string | null {
    if (!(target instanceof Element)) return null;
    const row = target.closest(ROW_SELECTOR);
    return row ? rowKeyAttribute(row) : null;
  }

  function isRowPrimaryAction(target: EventTarget | null): boolean {
    return target instanceof Element && target.closest('.cinder-selectable-row__primary') !== null;
  }

  async function focusRow(rowKey: string): Promise<void> {
    await tick();
    const row = rowElementFor(rowKey);
    const control =
      row?.querySelector<HTMLElement>('.cinder-selectable-row__primary') ??
      row?.querySelector<HTMLElement>(
        'details > summary:first-of-type, a[href], button:not(:disabled)',
      ) ??
      // A table row that opens on Enter takes focus itself.
      (row?.hasAttribute('tabindex') ? row : null);
    control?.focus();
  }

  function setSelection(next: string | null, automatic = false): void {
    if (next === selectedKey) return;
    selectedKey = next;
    if (next !== null) activeKey = next;
    const change: ListDetailSelectionChange = { automatic };
    onSelectedKeyChange?.(next, change);
  }

  async function open(rowKey: string): Promise<void> {
    setSelection(rowKey);
    if (below) {
      // The detail sits under the whole list, often past the screen's end: bring it into view and
      // move focus to it, as the pushed detail does, without a second scroll from the focus.
      await tick();
      const detailRegion = rootElement?.querySelector<HTMLElement>('.cinder-list-detail__detail');
      detailRegion?.focus({ preventScroll: true });
      detailRegion?.scrollIntoView?.({
        block: 'start',
        behavior: reducedMotion.current ? 'auto' : 'smooth',
      });
      return;
    }
    if (!narrow) {
      // A list left hidden hides again once an item is open, taking the row that had focus with it,
      // so focus moves to the toggle that brings the list back.
      if (!collapsed) return;
      await tick();
      rootElement?.querySelector<HTMLElement>('.cinder-list-detail__list-toggle')?.focus();
      return;
    }
    // The list is gone below `pushBelow`, so focus moves to the first control of the detail.
    await tick();
    (
      rootElement?.querySelector<HTMLElement>('.cinder-list-detail__back button') ??
      rootElement?.querySelector<HTMLElement>('.cinder-list-detail__detail')
    )?.focus();
  }

  async function back(): Promise<void> {
    const returnTo = selectedKey;
    setSelection(null);
    if (returnTo !== null) await focusRow(returnTo);
  }

  function handleClick(event: MouseEvent): void {
    const rowKey = rowKeyOf(event.target);
    if (rowKey !== null && isRowPrimaryAction(event.target)) void open(rowKey);
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Enter') {
      const button = event.target;
      if (
        button instanceof HTMLButtonElement &&
        isRowPrimaryAction(button) &&
        rowKeyOf(button) !== null
      ) {
        // Activate before a parent moves focus into the detail. Cancel the later browser click
        // so it cannot hit Back or a decision button there. Links keep native navigation.
        event.preventDefault();
        button.click();
      }
      return;
    }
    const step =
      event.key === 'j' || event.key === 'J'
        ? 1
        : event.key === 'k' || event.key === 'K'
          ? -1
          : null;
    if (step === null || ownsTypedKeys(event.target)) return;
    const next = moveCursor(keys, activeKey ?? selectedKey, step);
    if (next === null) return;
    event.preventDefault();
    activeKey = next;
    void focusRow(next);
  }
</script>

{#snippet listPane()}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <section
    class="cinder-list-detail__list"
    aria-label={label}
    aria-keyshortcuts={LIST_DETAIL_KEY_SHORTCUTS}
    onclick={handleClick}
    onkeydown={handleKeydown}
    bind:clientWidth={listPaneWidth}
    bind:clientHeight={listPaneHeight}
  >
    {#if header}
      <!-- The header keeps its whole width: its title starts on the search field's edge, and the
           list toggle is not in it but on the divider (drawn once, outside the pane). -->
      <header class="cinder-list-detail__header">
        <CompactActions compact={compactActions}>
          {@render header()}
        </CompactActions>
      </header>
    {/if}
    <div
      class={classNames('cinder-list-detail__rows', headerFade && 'cinder-_scroll-fade-start')}
      aria-busy={loading ? 'true' : undefined}
      {@attach headerFade ? markHeaderFade : undefined}
    >
      {#if loading}
        <Skeleton
          variant="list"
          rows={loadingRows}
          framed={false}
          label={loadingLabel}
          delay={LOADING_DELAY_MILLISECONDS}
          stillLoadingAfter={STILL_LOADING_MILLISECONDS}
          {...onLoadingCancel === undefined ? {} : { onCancel: onLoadingCancel }}
          class="cinder-list-detail__loading"
        />
      {:else if listBody}
        {@render listBody({ items, selectedKey, open: (rowKey) => void open(rowKey) })}
      {:else}
        <DataList
          {items}
          {key}
          {...groupBy ? { groupBy } : {}}
          {...listEmpty ? { empty: listEmpty } : {}}
        >
          {#snippet children(item)}
            {const rowKey = $derived(key(item))}
            <li
              class="cinder-list-detail__row"
              data-cinder-list-detail-key={rowKey}
              data-cinder-active={activeKey === rowKey ? '' : undefined}
            >
              {@render list?.(item, {
                selected: selectedKey === rowKey,
                active: activeKey === rowKey,
                open: () => void open(rowKey),
              })}
            </li>
          {/snippet}
        </DataList>
      {/if}
      <!-- Outside `items`: not a row, so it neither hides `listEmpty` nor takes part in J and K. -->
      {#if listFooter && !loading}
        <div class="cinder-list-detail__footer">
          {@render listFooter()}
        </div>
      {/if}
    </div>
  </section>
{/snippet}

{#snippet listToggle()}
  {const label = $derived(collapsed ? expandListLabel : collapseListLabel)}
  <Tooltip text={label} placement="right" describe={false}>
    <Button
      variant="ghost"
      size="sm"
      iconOnly
      aria-label={label}
      class="cinder-list-detail__list-toggle"
      onclick={() => void setListCollapsed(!collapsed)}
    >
      {#if collapsed}
        <ChevronsRight class="cinder-icon-md" aria-hidden="true" />
      {:else}
        <ChevronsLeft class="cinder-icon-md" aria-hidden="true" />
      {/if}
    </Button>
  </Tooltip>
{/snippet}

{#snippet toggleAnchor()}
  <!-- One button, mounted while the list shows and while it is hidden, so focus stays on it as it is
       pressed: a handle on the divider, inside the list pane, while the list shows (shown on hover
       and focus, always reachable by keyboard), and the top of the rail while it is hidden. -->
  <div
    class="cinder-list-detail__toggle"
    style:--_cinder-list-detail-list-width={`${String(listPaneWidth)}px`}
    style:--_cinder-list-detail-list-height={`${String(listPaneHeight)}px`}
  >
    {@render listToggle()}
  </div>
{/snippet}

{#snippet detailPane()}
  <!-- Without a Back button, or with the detail under the list, the region is where focus lands when
       an item opens, so it takes a programmatic tab stop of -1 (never a stop of the tab order). -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <section
    class="cinder-list-detail__detail"
    aria-label={detailLabel}
    tabindex={backVisible && !below ? undefined : -1}
  >
    {#if narrow && backVisible}
      <div class="cinder-list-detail__back">
        <Button variant="ghost" size="sm" onclick={() => void back()}>
          {#snippet leadingIcon()}<ChevronLeft
              class="cinder-icon-sm"
              aria-hidden="true"
            />{/snippet}
          {backLabel}
        </Button>
      </div>
    {/if}
    <div class="cinder-list-detail__detail-body">
      {#if loading}
        <div class="cinder-list-detail__loading-detail" aria-hidden="true">
          <Skeleton lines={5} delay={LOADING_DELAY_MILLISECONDS} />
        </div>
      {:else if selectedEntry}
        {@render detail(selectedEntry.item)}
      {:else if openFirst && selectedKey !== null}
        {#if notFound}
          {@render notFound(selectedKey)}
        {:else}
          <EmptyState title={notFoundTitle} description={notFoundDescription} />
        {/if}
      {:else if empty}
        {@render empty()}
      {:else if items.length === 0}
        <!-- Nothing listed, so nothing to choose: the list's own empty state is the only message,
             and the default detail stays blank rather than asking for a choice there is none of. -->
      {:else}
        <EmptyState title={emptyTitle} description={emptyDescription} />
      {/if}
    </div>
  </section>
{/snippet}

<div
  {...rest}
  bind:this={rootElement}
  {@attach resizeAttachment}
  class={classNames('cinder-list-detail', className)}
  data-cinder-layout={narrow ? 'stacked' : below ? 'below' : 'split'}
  data-cinder-flush-detail={flushDetail ? '' : undefined}
  data-cinder-flush-list={flushList ? '' : undefined}
  data-cinder-square-frame={squareFrame ? '' : undefined}
  data-cinder-showing={narrow ? (showsDetail ? 'detail' : 'list') : undefined}
  data-cinder-list-collapsed={collapsed ? '' : undefined}
  data-cinder-handle-inset={handleInset ? '' : undefined}
>
  {#if narrow}
    {#if showsDetail}
      {@render detailPane()}
    {:else}
      {@render listPane()}
    {/if}
  {:else if below}
    <div class="cinder-list-detail__below">
      {#if toggleShown}
        {@render toggleAnchor()}
      {/if}
      {#if collapsed}
        <div class="cinder-list-detail__rail"></div>
      {/if}
      {#if !collapsed}
        {@render listPane()}
      {/if}
      {@render detailPane()}
    </div>
  {:else}
    <!-- Hiding the list keeps the panels, and the open item in them, mounted: the list pane and
         the divider are out of the layout and the list is not drawn, so nothing in it can take
         focus, and the rail beside them keeps the way back. An open item that mounted again
         would read its data again and could take focus for itself. -->
    <div class="cinder-list-detail__split">
      {#if toggleShown}
        {@render toggleAnchor()}
      {/if}
      {#if collapsed}
        <div class="cinder-list-detail__rail"></div>
      {/if}
      <ResizablePanels {panes} class="cinder-list-detail__panels" onLayoutCommit={commitLayout}>
        {#snippet children(pane)}
          {#if pane.id === 'list'}
            {#if !collapsed}
              {@render listPane()}
            {/if}
          {:else}
            {@render detailPane()}
          {/if}
        {/snippet}
      </ResizablePanels>
    </div>
  {/if}
</div>
