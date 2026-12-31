<script lang="ts" module>
  export type {
    AppliedFilter,
    ChoiceFacet,
    CustomFacet,
    FacetDefinition,
    FacetOption,
    FilterBarLayout,
    FilterBarProps,
    FilterSegment,
    SelectFacet,
    ToggleFacet,
    ToggleFacetTone,
  } from './filter-bar.types.ts';
</script>

<script lang="ts">
  import { tick, untrack } from 'svelte';
  import type { Attachment } from 'svelte/attachments';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import Funnel from '@lucide/svelte/icons/funnel';
  import Search from '@lucide/svelte/icons/search';
  import X from '@lucide/svelte/icons/x';

  import { useViewportBelow } from '@lostgradient/foundation/_internal/viewport-below.svelte.ts';
  import VisuallyHiddenLiveRegion from '@lostgradient/foundation/components/_visually-hidden-live-region.svelte';
  import { default as Button } from '@lostgradient/button/components/button/index.ts';
  import { default as Checkbox } from '@lostgradient/checkbox/components/checkbox/index.ts';
  import { default as Chip } from '@lostgradient/chip/components/chip/index.ts';
  import { default as Popover } from '@lostgradient/popover/components/popover/index.ts';
  import { default as Segment } from '@lostgradient/segmented-control/components/segment/index.ts';
  import { default as SegmentedControl } from '@lostgradient/segmented-control/components/segmented-control/index.ts';
  import { default as SearchField } from '@lostgradient/search-field/components/search-field/index.ts';
  import { default as Select } from '@lostgradient/select/components/select/index.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import FilterBarFacetChip from './filter-bar-facet-chip.svelte';
  import FilterBarOptions from './filter-bar-options.svelte';
  import {
    FILTER_BAR_PHONE_BREAKPOINT,
    FILTER_BAR_TABLET_BREAKPOINT,
    appliedSummary,
    appliedValues,
    foldableFacetKeys,
    formKey,
    fromControlValue,
    isCollapsible,
    isMenuOnly,
    layoutForm,
    measureFilterBarRow,
    nextFilterBarFit,
    optionLabel,
    resolveFilterBarForm,
    segmentSelectLabel,
    toControlValue,
    viewportLayout,
    widerForm,
  } from './filter-bar.utilities.ts';
  import type { FilterBarForm } from './filter-bar.utilities.ts';

  import type {
    AppliedFilter,
    ChoiceFacet,
    FacetDefinition,
    FilterBarProps,
    SelectFacet,
    ToggleFacet,
  } from './filter-bar.types.ts';
  import './filter-bar.css';

  const generatedId = $props.id();

  let {
    'aria-label': ariaLabel = 'Filters',
    segments: segmentsProp,
    segmentValue,
    segmentsLabel: segmentsLabelProp,
    searchQuery,
    searchVisible = true,
    searchPlaceholder = 'Search…',
    searchAriaLabel = 'Search',
    searchPosition,
    facets = [],
    appliedFilters = [],
    appliedPlacement = 'trailing',
    foldOrder = [],
    menuLabel,
    layout: forcedLayout = 'auto',
    disabled = false,
    class: className,
    onSegmentChange,
    onSearchChange,
    onFacetChange,
    onFacetValuesChange,
    onFilterRemove,
    ...rest
  }: FilterBarProps = $props();

  const searchId = $derived(`${generatedId}-search`);

  const segments = $derived(segmentsProp ?? []);
  // What the segments choose differs by page, so there is no default name. An untyped caller that
  // passes segments without one fails here, on the server and the client alike, rather than
  // naming them something wrong.
  function requireSegmentsLabel(): string {
    if (segmentsProp === undefined) return '';
    const trimmed = segmentsLabelProp?.trim() ?? '';
    if (trimmed === '') {
      throw new Error('FilterBar requires a non-empty segmentsLabel when segments are passed.');
    }
    return trimmed;
  }
  // Checked once as the bar is created, so a bar with no segments to draw still refuses one that
  // has no name, then again whenever the segments or the label change.
  requireSegmentsLabel();
  const segmentsLabel = $derived(requireSegmentsLabel());

  // Internal uncontrolled search value when searchQuery is not provided.
  let internalSearchQuery = $state('');
  const isSearchControlled = $derived(searchQuery !== undefined);
  const currentSearchQuery = $derived(
    isSearchControlled ? (searchQuery ?? '') : internalSearchQuery,
  );

  // The chosen segment, uncontrolled until the consumer passes `segmentValue`.
  let internalSegment: string | undefined = $state();
  const currentSegment = $derived(segmentValue ?? internalSegment ?? segments[0]?.value ?? '');

  const phone = useViewportBelow(() => FILTER_BAR_PHONE_BREAKPOINT);
  const tablet = useViewportBelow(() => FILTER_BAR_TABLET_BREAKPOINT);

  const collapsible = $derived(isCollapsible({ segments, facets }));
  const viewport = $derived(viewportLayout(phone.current, tablet.current));
  // The chips that may move into the Filter menu when the medium form runs out of room, in the
  // order they move: an applied chip never does, so a filter that is on stays in the bar.
  const foldable = $derived(
    foldableFacetKeys(facets, new Set(appliedFilters.map((filter) => filter.key)), foldOrder),
  );
  // The widest form the bar's row was measured to fit. Until it is measured (on the server, and
  // before the first measurement in the browser) the viewport alone decides.
  let fitted: FilterBarForm = $state(layoutForm('wide'));
  const form = $derived(
    resolveFilterBarForm({
      collapsible,
      forced: forcedLayout,
      viewport,
      fitted,
      foldable: foldable.length,
    }),
  );
  const layout = $derived(form.layout);
  // The chips the medium form has moved into its Filter menu.
  const foldedKeys = $derived(new Set(layout === 'medium' ? foldable.slice(0, form.folded) : []));

  // A bar with segments or chips puts its search at the end of the row; a bar of selects alone
  // starts with it, as a list pane's filters do.
  const searchAtStart = $derived((searchPosition ?? (collapsible ? 'end' : 'start')) === 'start');

  // Everything that changes how wide a form's controls are. A measurement is remembered against it,
  // by value, so fresh arrays with the same labels and counts keep what was measured.
  const contentsKey = $derived(
    JSON.stringify([
      segments.map((segment) => [segment.label, segment.count ?? null]),
      segmentsLabel,
      currentSegment,
      facets.map((facet) => [
        facet.type,
        facet.key,
        facet.label,
        facet.type === 'select'
          ? [facet.placeholder ?? null, facet.options.map((option) => option.label)]
          : null,
        facet.type === 'toggle' ? (facet.count ?? null) : null,
        isMenuOnly(facet),
      ]),
      appliedFilters.map((filter) => [filter.key, filter.label, appliedValues(filter)]),
      foldOrder,
      menuLabel,
      searchVisible,
      searchAtStart,
    ]),
  );

  let rowElement: HTMLDivElement | undefined = $state();
  // Bumped when the bar's width changes, when fonts finish loading, and when focus moves while a
  // wider form waits to be measured: each asks the bar to measure its row again.
  let measureRequest = $state(0);
  // What each form was measured to need, for the contents (and fonts) in `measuredKey`.
  const needs = new Map<string, number>();
  let measuredKey = '';
  let fontsLoaded = 0;
  let waitingToProbe = false;

  /** Whether focus or an open popup is inside the bar, so drawing another form would disturb it. */
  function busy(): boolean {
    if (barElement === undefined) return false;
    return (
      barElement.contains(document.activeElement) ||
      barElement.querySelector('[aria-expanded="true"]') !== null
    );
  }

  // Measures the drawn row and steps the layout down when it overflows, or up when the wider form
  // fits. It runs after the DOM is updated and before the browser paints, so a form that does not
  // fit is never seen; a change of `fitted` redraws and measures again, and the remembered needs
  // stop that at the form that fits.
  $effect(() => {
    // The client has run the bar's layout: the server's wrapped first-paint form (filter-bar.css)
    // gives way to the measured one. It is set on the element itself, ahead of the measurement
    // below, because the measurement reads the row as it will stay drawn, and a template attribute
    // would not reach the DOM until after this effect. It is never in server markup.
    untrack(() => barElement)?.setAttribute('data-cinder-measured', '');
    void measureRequest;
    const drawn = form;
    const key = contentsKey;
    const cap = viewport;
    const foldableCount = foldable.length;
    const row = rowElement;
    if (forcedLayout !== 'auto' || !collapsible || row === undefined) return;
    untrack(() => {
      const fullKey = `${String(fontsLoaded)}:${key}`;
      if (fullKey !== measuredKey) {
        needs.clear();
        measuredKey = fullKey;
      }
      const available = row.clientWidth;
      // Nothing measured (a hidden bar, or a DOM with no layout) keeps the viewport's layout.
      if (available <= 0) return;
      const need = measureFilterBarRow(row);
      if (need > available) needs.set(formKey(drawn), need);
      const next = nextFilterBarFit({
        drawn,
        viewport: cap,
        foldable: foldableCount,
        need,
        available,
        widerNeed: needs.get(formKey(widerForm(drawn, foldableCount))),
        mayProbe: !busy(),
      });
      waitingToProbe = next.waiting;
      if (next.fitted !== undefined) fitted = next.fitted;
    });
  });

  // The bar's own width, so a wide form beside a wide sidebar steps down instead of overflowing, and
  // the moments a measurement can go stale without the contents changing: fonts that finish
  // loading, and focus leaving a bar that put off drawing a wider form.
  const measureWidth: Attachment<HTMLDivElement> = (node) => {
    let lastWidth = 0;
    const observer =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver((entries) => {
            const width = (entries as ResizeObserverEntry[] | undefined)?.[0]?.contentRect.width;
            if (typeof width !== 'number' || width === lastWidth) return;
            lastWidth = width;
            measureRequest += 1;
          });
    observer?.observe(node);
    const fonts = typeof document === 'undefined' ? undefined : document.fonts;
    const fontsChanged = (): void => {
      fontsLoaded += 1;
      measureRequest += 1;
    };
    fonts?.addEventListener('loadingdone', fontsChanged);
    // Focus that lands somewhere, or leaves for nothing. A move between two controls in the bar
    // also fires a focusout, with the next control as its related target, which is skipped: while
    // it is dispatched the bar holds no focus, so a measurement then would draw a wider form under it.
    const focusMoved = (event: FocusEvent): void => {
      if (!waitingToProbe) return;
      if (event.type === 'focusout' && event.relatedTarget !== null) return;
      measureRequest += 1;
    };
    document.addEventListener('focusin', focusMoved);
    document.addEventListener('focusout', focusMoved);
    return () => {
      observer?.disconnect();
      fonts?.removeEventListener('loadingdone', fontsChanged);
      document.removeEventListener('focusin', focusMoved);
      document.removeEventListener('focusout', focusMoved);
    };
  };

  function appliedFilterFor(key: string): AppliedFilter | undefined {
    return appliedFilters.find((filter) => filter.key === key);
  }

  // Facet controls are fully controlled by `appliedFilters`: the value a facet shows is whatever
  // applied filter owns its key, or empty. There is no separate internal source of truth, which
  // would let a select keep showing a value the parent has cleared (URL-state reset, saved filters).
  function resolveFacetValue(key: string): string {
    return appliedFilterFor(key)?.value ?? '';
  }

  /**
   * A select facet as a list of options that begins with the row that clears it. Each option keeps
   * its `code`, which Select draws in the monospace face in the list and on the control.
   */
  function selectOptions(
    facet: SelectFacet,
  ): { value: string; label: string; disabled?: boolean; code?: boolean }[] {
    return [{ value: toControlValue(''), label: facet.placeholder ?? 'All' }, ...facet.options];
  }

  /** A select facet seen as a single choice, so the Filter menu can draw it like one. */
  function asSingleChoice(facet: SelectFacet): ChoiceFacet {
    return {
      type: 'choice',
      key: facet.key,
      label: facet.label,
      multiple: false,
      options: selectOptions(facet),
      ...(facet.disabled === undefined ? {} : { disabled: facet.disabled }),
    };
  }

  /** What a facet currently reads, in words, for the Filter menu's row and the live region. */
  function facetSummary(facet: FacetDefinition): string {
    const applied = appliedFilterFor(facet.key);
    if (applied === undefined) return '';
    if (facet.type === 'choice') return appliedSummary(facet, applied);
    if (facet.type === 'select') return optionLabel(facet.options, applied.value);
    if (facet.type === 'toggle') return 'On';
    return applied.value;
  }

  // An applied filter no facet draws, such as a window a link put in the address, still gets a chip
  // so the person can see it and remove it.
  const orphanFilters = $derived(
    appliedFilters.filter((filter) => !facets.some((facet) => facet.key === filter.key)),
  );

  // The facets that have a control in the row, and those that live only in the Filter menu
  // (`menuOnly`): the menu is opened by one icon button in every layout but the narrow one, which
  // already holds every facet in it. A menu-only facet that has a value is drawn in the row as a
  // removable chip, so a filter that is on is never out of sight.
  const rowFacets = $derived(facets.filter((facet) => !isMenuOnly(facet)));
  const menuOnlyFacets = $derived(facets.filter((facet) => isMenuOnly(facet)));
  const menuOnlyChips = $derived(
    appliedFilters.filter((filter) => menuOnlyFacets.some((facet) => facet.key === filter.key)),
  );

  // The narrow bar's line of chips, without the filters the page already shows.
  const narrowChips = $derived(appliedFilters.filter((filter) => filter.chipVisible !== false));

  const activeSummaries = $derived([
    ...facets.flatMap((facet) => {
      const summary = facetSummary(facet);
      return summary === '' ? [] : [`${facet.label}: ${summary}`];
    }),
    ...orphanFilters.map((filter) => `${filter.label}: ${appliedValues(filter).join(', ')}`),
  ]);
  // One entry can stand for several filters, such as the conditions of one query.
  const appliedCount = $derived(
    facets
      .filter((facet) => facetSummary(facet) !== '')
      .reduce((total, facet) => total + (appliedFilterFor(facet.key)?.count ?? 1), 0) +
      orphanFilters.reduce((total, filter) => total + (filter.count ?? 1), 0),
  );
  // Live region summary message — always in DOM, content changes when filters change.
  const summaryMessage = $derived(
    activeSummaries.length === 0
      ? ''
      : `${appliedCount} active filter${appliedCount === 1 ? '' : 's'}: ${activeSummaries.join(', ')}`,
  );

  // An applied choice chip is drawn after the chips still waiting for a value, so a facet's place
  // does not depend on the order the consumer listed them in. The facets are one keyed list, so a
  // chip that gains a value moves instead of remounting, and its open popover stays with it.
  const orderedFacets = $derived([
    ...rowFacets.filter((facet) => !(facet.type === 'choice' && appliedFilterFor(facet.key))),
    ...rowFacets.filter((facet) => facet.type === 'choice' && appliedFilterFor(facet.key)),
  ]);

  // With `appliedPlacement="leading"` the row reads in the order the query was built: the applied
  // filters first, in `appliedFilters` order, then the chips still waiting for a value, then the
  // select and custom facets. One keyed list holds all of them, so a chip that gains a value moves
  // to its place instead of remounting, and its open popover stays with it. The key of a facet is
  // the same applied or not.
  type LeadingItem =
    | { id: string; kind: 'facet'; facet: FacetDefinition }
    | { id: string; kind: 'filter'; filter: AppliedFilter };

  const leadingItems = $derived.by((): LeadingItem[] => {
    if (appliedPlacement !== 'leading') return [];
    const inRow = rowFacets.filter((facet) => !foldedKeys.has(facet.key));
    const isChip = (facet: FacetDefinition): boolean =>
      facet.type === 'choice' || facet.type === 'toggle';
    const applied: LeadingItem[] = [];
    for (const filter of appliedFilters) {
      const facet = inRow.find((candidate) => candidate.key === filter.key);
      if (facet !== undefined) {
        // A select or custom facet keeps its value on its own control: it is not an applied chip.
        if (isChip(facet)) applied.push({ id: `facet:${facet.key}`, kind: 'facet', facet });
      } else if (
        !facets.some((candidate) => candidate.key === filter.key && !isMenuOnly(candidate))
      ) {
        // No facet draws it, or it is a menu-only facet's value: a chip of its own.
        applied.push({ id: `filter:${filter.key}`, kind: 'filter', filter });
      }
    }
    const waiting = inRow
      .filter((facet) => isChip(facet) && appliedFilterFor(facet.key) === undefined)
      .map((facet): LeadingItem => ({ id: `facet:${facet.key}`, kind: 'facet', facet }));
    const controls = inRow
      .filter((facet) => !isChip(facet))
      .map((facet): LeadingItem => ({ id: `facet:${facet.key}`, kind: 'facet', facet }));
    return [...applied, ...waiting, ...controls];
  });

  function handleSegmentChange(next: string): void {
    if (segmentValue === undefined) internalSegment = next;
    onSegmentChange?.(next);
  }

  function handleSearchInput(value: string): void {
    if (!isSearchControlled) {
      internalSearchQuery = value;
    }
    onSearchChange?.(value);
  }

  // The bar's root and the narrow form's Filter menu are looked up when focus needs a new home, since
  // the control that held it has just unmounted.
  let barElement: HTMLDivElement | undefined = $state();

  function menuElement(): HTMLElement | null {
    return document.getElementById(`${generatedId}-menu`);
  }

  function removeButtons(): HTMLElement[] {
    return [menuElement(), barElement ?? null].flatMap((scope) =>
      scope === null || scope === undefined
        ? []
        : [...scope.querySelectorAll<HTMLElement>('.cinder-filter-bar__chip-remove')],
    );
  }

  /** The first enabled match of a selector inside the Filter menu, then inside the bar. */
  function firstFocusable(selector: string): HTMLElement | null {
    for (const scope of [menuElement(), barElement ?? null]) {
      const found = scope?.querySelector<HTMLElement>(selector);
      if (found !== null && found !== undefined && !found.hasAttribute('disabled')) return found;
    }
    return null;
  }

  /** Where focus goes when the control that held it was removed and its facet has no add chip. */
  function fallbackFocusTarget(removedIndex: number): HTMLElement | null {
    const remaining = removeButtons();
    return (
      remaining[Math.min(removedIndex, remaining.length - 1)] ??
      firstFocusable(`[id^="${generatedId}-facet-"]`) ??
      firstFocusable('.cinder-filter-bar__menu-row:not([data-cinder-static])') ??
      firstFocusable('.cinder-filter-bar__menu-button') ??
      firstFocusable('input.cinder-search-field__input') ??
      firstFocusable('.cinder-filter-bar__search-button') ??
      barElement ??
      null
    );
  }

  async function handleFilterRemove(key: string, origin?: HTMLElement | null): Promise<void> {
    const rowButton = origin
      ?.closest('.cinder-filter-bar__menu-section')
      ?.querySelector<HTMLButtonElement>('button.cinder-filter-bar__menu-row');
    const removedIndex =
      origin === undefined || origin === null ? 0 : removeButtons().indexOf(origin);
    onFilterRemove?.(key);
    await tick();
    // A choice facet's chip has become its add chip in the same place, so focus lands on that. A
    // filter no facet draws has nothing left to land on, so focus moves to the nearest control
    // instead of falling to the page.
    const addChip = document.getElementById(triggerId(key));
    if (rowButton?.isConnected && !rowButton.disabled) rowButton.focus();
    else if (addChip !== null) addChip.focus();
    else fallbackFocusTarget(Math.max(removedIndex, 0))?.focus();
  }

  /** Clears the search and every applied filter, one at a time so a consumer that rewrites the whole query reads each change. */
  async function clearEverything(): Promise<void> {
    if (currentSearchQuery !== '') handleSearchInput('');
    await tick();
    // A copy: removing a filter changes the list being walked.
    const applied = appliedFilters.slice();
    for (const filter of applied) {
      onFilterRemove?.(filter.key);
      await tick();
    }
  }

  function triggerId(key: string): string {
    return `${generatedId}-facet-${key}`;
  }

  function changeFacetValues(facet: ChoiceFacet, values: readonly string[]): void {
    onFacetValuesChange?.(facet.key, values);
  }

  // The Filter menu (narrow form) and the search popover (medium form).
  let menuOpen = $state(false);
  let menuSection: string | undefined = $state();
  let searchOpen = $state(false);
  // A newly checked toggle returns to the bar. Keep its checkbox in this open menu so it
  // can be unchecked in place, even if there are no chips left to fold.
  let menuToggledKeys = $state<ReadonlySet<string>>(new Set());

  function setMenuOpen(open: boolean): void {
    menuOpen = open;
    if (!open) menuToggledKeys = new Set();
  }

  async function changeMenuToggle(
    facet: ToggleFacet,
    checked: boolean,
    whole: boolean,
  ): Promise<void> {
    const retained = !whole && !facet.menuOnly && menuToggledKeys.has(facet.key);
    if (!whole && !facet.menuOnly) {
      if (checked) menuToggledKeys = new Set([...menuToggledKeys, facet.key]);
      else if (retained) {
        menuToggledKeys = new Set([...menuToggledKeys].filter((key) => key !== facet.key));
        // The applied toggle was in the row. Retry the currently drawn fold count so an older
        // count does not fold it again before the fitter can measure the cleared row.
        if (fitted.folded > form.folded) fitted = form;
      }
    }
    onFacetChange?.(facet.key, checked ? 'true' : '');
    if (checked || !retained) return;
    await tick();
    if (
      layout === 'medium' &&
      foldedKeys.size === 0 &&
      menuOnlyFacets.length === 0 &&
      menuToggledKeys.size === 0
    ) {
      setMenuOpen(false);
    }
  }

  function menuItems(menuFacets: readonly FacetDefinition[], whole: boolean) {
    if (!whole) return menuFacets;
    if (appliedPlacement !== 'leading') return [...menuFacets, ...orphanFilters];

    const byKey = new Map(menuFacets.map((facet) => [facet.key, facet]));
    const applied = new Map(
      appliedFilters.map((filter) => [filter.key, byKey.get(filter.key) ?? filter]),
    );
    return [...applied.values(), ...menuFacets.filter((facet) => !applied.has(facet.key))];
  }

  function toggleSection(key: string): void {
    menuSection = menuSection === key ? undefined : key;
  }
</script>

{#snippet searchField(id: string, inRow: boolean = false)}
  <SearchField
    {id}
    compactTouch={inRow}
    class="cinder-filter-bar__search"
    value={currentSearchQuery}
    placeholder={searchPlaceholder}
    aria-label={searchAriaLabel}
    {disabled}
    onValueChange={handleSearchInput}
  />
{/snippet}

{#snippet segmentsControl()}
  {#if layout === 'wide' || layout === 'search-folded'}
    <SegmentedControl
      id={`${generatedId}-segments`}
      class="cinder-filter-bar__segments"
      label={segmentsLabel}
      labelVisible={false}
      value={currentSegment}
      {disabled}
      onValueChange={handleSegmentChange}
    >
      {#each segments as segment (segment.value)}
        <Segment value={segment.value} count={segment.count} disabled={segment.disabled}>
          {segment.label}
        </Segment>
      {/each}
    </SegmentedControl>
  {:else}
    <Select
      id={`${generatedId}-segments`}
      class="cinder-filter-bar__segments-select"
      presentation="listbox"
      data-cinder-compact-touch=""
      label={segmentsLabel}
      labelVisible={false}
      valuePrefix={`${segmentsLabel}:`}
      value={currentSegment}
      {disabled}
      options={segments.map((segment) => ({
        value: segment.value,
        label: segmentSelectLabel(segment),
        ...(segment.disabled === undefined ? {} : { disabled: segment.disabled }),
      }))}
      onValueChange={handleSegmentChange}
    />
  {/if}
{/snippet}

{#snippet selectControl(facet: SelectFacet)}
  <!-- A facet holding a value other than its clearing row reads as set, the way a tinted chip does:
       its value in the accent, and the control marked applied. -->
  {const applied = $derived(resolveFacetValue(facet.key) !== '')}
  <Select
    id={triggerId(facet.key)}
    class="cinder-filter-bar__select"
    presentation="listbox"
    tone={applied ? 'accent' : 'default'}
    data-cinder-applied={applied ? '' : undefined}
    data-cinder-compact-touch=""
    label={facet.label}
    labelVisible={false}
    valuePrefix={`${facet.label}:`}
    value={toControlValue(resolveFacetValue(facet.key))}
    disabled={disabled || facet.disabled === true}
    options={selectOptions(facet)}
    onValueChange={(next) => onFacetChange?.(facet.key, fromControlValue(next))}
  />
{/snippet}

{#snippet toggleControl(facet: ToggleFacet)}
  {const pressed = $derived(appliedFilterFor(facet.key) !== undefined)}
  <Chip
    mode="toggle"
    density="toolbar"
    class="cinder-filter-bar__toggle"
    variant={pressed ? 'warning' : 'neutral'}
    label={facet.count === undefined ? facet.label : `${facet.label} ${facet.count}`}
    {pressed}
    disabled={disabled || facet.disabled === true}
    onPressedChange={(next) => onFacetChange?.(facet.key, next ? 'true' : '')}
  >
    {#snippet leadingIcon()}
      <span
        class="cinder-filter-bar__dot"
        data-cinder-tone={facet.tone ?? 'warning'}
        aria-hidden="true"
      ></span>
    {/snippet}
  </Chip>
{/snippet}

{#snippet customControl(facet: Extract<FacetDefinition, { type: 'custom' }>)}
  {@render facet.control({
    value: resolveFacetValue(facet.key),
    onValueChange: (value: string) => {
      onFacetChange?.(facet.key, value);
    },
    disabled,
  })}
{/snippet}

<!-- The narrow menu includes all facets, unmatched filters and search. The other menu defaults to
     an icon button to save room. -->
{#snippet filterMenu(menuFacets: readonly FacetDefinition[], whole: boolean)}
  <Popover lazy bind:open={() => menuOpen, setMenuOpen} label="Filter" placement="bottom-start">
    {#snippet trigger()}
      {const visibleMenuLabel = $derived(menuLabel?.trim() ? menuLabel : undefined)}
      {#if whole || visibleMenuLabel !== undefined}
        {const label = $derived(visibleMenuLabel ?? 'Filter')}
        <Button
          type="button"
          variant="secondary"
          class="cinder-filter-bar__menu-button"
          {disabled}
          aria-label={appliedCount === 0 ? label : `${label}, ${appliedCount} applied`}
          aria-haspopup="dialog"
          aria-expanded={menuOpen}
          onclick={() => setMenuOpen(!menuOpen)}
        >
          {#snippet leadingIcon()}<Funnel class="cinder-icon-xs" />{/snippet}
          <span class="cinder-filter-bar__menu-button-label">{label}</span>
          {#if appliedCount > 0}
            <span class="cinder-filter-bar__menu-count" aria-hidden="true">{appliedCount}</span>
          {/if}
        </Button>
      {:else}
        <Button
          type="button"
          variant="secondary"
          iconOnly
          class="cinder-filter-bar__menu-button"
          {disabled}
          aria-label="Filter"
          aria-haspopup="dialog"
          aria-expanded={menuOpen}
          onclick={() => setMenuOpen(!menuOpen)}
        >
          <Funnel class="cinder-icon-xs" />
        </Button>
      {/if}
    {/snippet}

    <div id={`${generatedId}-menu`} class="cinder-filter-bar__menu">
      {#each menuItems(menuFacets, whole) as item (item.key)}
        <div class="cinder-filter-bar__menu-section">
          {#if !('type' in item)}
            {const summary = $derived(appliedValues(item).join(', '))}
            <div class="cinder-filter-bar__menu-heading">
              <div class="cinder-filter-bar__menu-row" data-cinder-static="">
                <span class="cinder-filter-bar__menu-label">{item.label}</span>
                <span class="cinder-filter-bar__menu-value">{summary}</span>
              </div>
              {@render menuRemove(item.key, item.label, summary)}
            </div>
          {:else if item.type === 'toggle'}
            <div
              class="cinder-filter-bar__menu-row cinder-filter-bar__menu-toggle"
              data-cinder-static=""
            >
              <Checkbox
                label={item.count === undefined ? item.label : `${item.label} ${item.count}`}
                checked={appliedFilterFor(item.key) !== undefined}
                disabled={disabled || item.disabled === true}
                onCheckedChange={(next) => changeMenuToggle(item, next, whole)}
              />
            </div>
          {:else}
            {const facet = $derived(item)}
            {const summary = $derived(
              facet.type === 'custom' && facet.summary !== undefined
                ? facet.summary
                : facetSummary(facet),
            )}
            {const open = $derived(menuSection === facet.key)}
            {const applied = $derived(appliedFilterFor(facet.key))}
            <div class="cinder-filter-bar__menu-heading">
              <button
                type="button"
                class="cinder-filter-bar__menu-row"
                aria-expanded={open}
                aria-controls={open ? `${generatedId}-menu-${facet.key}` : undefined}
                {disabled}
                onclick={() => toggleSection(facet.key)}
              >
                <span class="cinder-filter-bar__menu-label">{facet.label}</span>
                <span
                  class="cinder-filter-bar__menu-value"
                  data-cinder-empty={summary === '' ? '' : undefined}
                  >{summary === '' ? 'Any' : summary}</span
                >
                <ChevronDown
                  class="cinder-icon-xs cinder-filter-bar__menu-chevron"
                  aria-hidden="true"
                />
              </button>
              {#if applied !== undefined}
                {@render menuRemove(facet.key, facet.label, summary)}
              {/if}
            </div>
            {#if open}
              <div id={`${generatedId}-menu-${facet.key}`} class="cinder-filter-bar__menu-body">
                {#if facet.type === 'choice'}
                  <FilterBarOptions
                    {facet}
                    values={applied === undefined ? [] : appliedValues(applied)}
                    titleId={`${generatedId}-menu-${facet.key}-title`}
                    titleVisible={false}
                    {disabled}
                    onValuesChange={(values) => changeFacetValues(facet, values)}
                    onValueChange={(value) => onFacetChange?.(facet.key, value)}
                    onRemove={facet.multiple === false && applied !== undefined
                      ? (origin) => handleFilterRemove(facet.key, origin)
                      : undefined}
                  />
                {:else if facet.type === 'select'}
                  <FilterBarOptions
                    facet={asSingleChoice(facet)}
                    values={[toControlValue(resolveFacetValue(facet.key))]}
                    titleId={`${generatedId}-menu-${facet.key}-title`}
                    titleVisible={false}
                    {disabled}
                    onValuesChange={() => {}}
                    onValueChange={(value) => onFacetChange?.(facet.key, fromControlValue(value))}
                  />
                {:else}
                  {@render customControl(facet)}
                {/if}
              </div>
            {/if}
          {/if}
        </div>
      {/each}
      {#if whole && searchVisible}
        <div class="cinder-filter-bar__menu-section">
          <div class="cinder-filter-bar__menu-heading">
            <button
              type="button"
              class="cinder-filter-bar__menu-row"
              aria-expanded={menuSection === '__search'}
              aria-controls={menuSection === '__search' ? `${generatedId}-menu-search` : undefined}
              {disabled}
              onclick={() => toggleSection('__search')}
            >
              <span class="cinder-filter-bar__menu-label">Search</span>
              {#if currentSearchQuery !== ''}
                <span class="cinder-filter-bar__menu-value">{currentSearchQuery}</span>
              {/if}
              <ChevronDown
                class="cinder-icon-xs cinder-filter-bar__menu-chevron"
                aria-hidden="true"
              />
            </button>
          </div>
          {#if menuSection === '__search'}
            <div id={`${generatedId}-menu-search`} class="cinder-filter-bar__menu-body">
              {@render searchField(`${searchId}-menu`)}
            </div>
          {/if}
        </div>
      {/if}
      {#if whole}
        <div class="cinder-filter-bar__menu-footer">
          {#if appliedCount > 0 || currentSearchQuery !== ''}
            <Button
              type="button"
              variant="ghost"
              class="cinder-filter-bar__menu-clear"
              {disabled}
              onclick={clearEverything}
            >
              Clear all
            </Button>
          {/if}
          <Button
            type="button"
            variant="primary"
            class="cinder-filter-bar__menu-done"
            onclick={() => setMenuOpen(false)}
          >
            Done
          </Button>
        </div>
      {/if}
    </div>
  </Popover>
{/snippet}

{#snippet menuRemove(key: string, label: string, summary: string)}
  <button
    type="button"
    class="cinder-filter-bar__chip-remove"
    {disabled}
    aria-label={`Remove filter: ${label}: ${summary}`}
    onclick={(event) => handleFilterRemove(key, event.currentTarget)}
  >
    <X class="cinder-icon-xs" aria-hidden="true" />
  </button>
{/snippet}

{#snippet searchButton()}
  <Popover lazy bind:open={searchOpen} label={searchAriaLabel} placement="bottom-end">
    {#snippet trigger()}
      <Button
        type="button"
        variant="secondary"
        iconOnly
        class="cinder-filter-bar__search-button"
        {disabled}
        aria-label={searchAriaLabel}
        aria-haspopup="dialog"
        aria-expanded={searchOpen}
        data-cinder-active={currentSearchQuery === '' ? undefined : ''}
        onclick={() => (searchOpen = !searchOpen)}
      >
        <Search class="cinder-icon-xs" />
      </Button>
    {/snippet}
    <div class="cinder-filter-bar__search-popover">
      {@render searchField(`${searchId}-popover`)}
    </div>
  </Popover>
{/snippet}

{#snippet facetControl(facet: FacetDefinition)}
  {#if facet.type === 'select'}
    <div class="cinder-filter-bar__facet">{@render selectControl(facet)}</div>
  {:else if facet.type === 'choice'}
    <FilterBarFacetChip
      {facet}
      applied={appliedFilterFor(facet.key)}
      triggerId={triggerId(facet.key)}
      {disabled}
      onValuesChange={(values) => changeFacetValues(facet, values)}
      onValueChange={(value) => onFacetChange?.(facet.key, value)}
      onRemove={(origin) => handleFilterRemove(facet.key, origin)}
    />
  {:else if facet.type === 'toggle'}
    {@render toggleControl(facet)}
  {:else}
    <div class="cinder-filter-bar__facet">{@render customControl(facet)}</div>
  {/if}
{/snippet}

{#snippet facetControls()}
  {const retainedKeys = $derived(layout === 'medium' ? menuToggledKeys : new Set<string>())}
  {#if foldedKeys.size > 0 || menuOnlyFacets.length > 0 || retainedKeys.size > 0}
    {@render filterMenu(
      [
        ...rowFacets.filter((facet) => foldedKeys.has(facet.key) || retainedKeys.has(facet.key)),
        ...menuOnlyFacets,
      ],
      false,
    )}
  {/if}
  {#if appliedPlacement === 'leading'}
    {#each leadingItems as item (item.id)}
      {#if item.kind === 'filter'}
        {@render appliedChip(item.filter)}
      {:else}
        {@render facetControl(item.facet)}
      {/if}
    {/each}
  {:else}
    {#each orderedFacets.filter((facet) => !foldedKeys.has(facet.key)) as facet (facet.key)}
      {@render facetControl(facet)}
    {/each}
    {#each orphanFilters as filter (filter.key)}
      {@render appliedChip(filter)}
    {/each}
    {#each menuOnlyChips as filter (filter.key)}
      {@render appliedChip(filter)}
    {/each}
  {/if}
{/snippet}

<!-- A filter with no control in the row: removable, and named with its value ("Failed at step:
     charge-card"). A filter no facet owns, and an applied facet that lives only in the Filter menu
     (`menuOnly`), are drawn this way. -->
{#snippet appliedChip(filter: AppliedFilter)}
  <!-- The words the facet itself reads, so a chip never shows an option's value. -->
  {const summary = $derived.by(() => {
    const facet = facets.find((candidate) => candidate.key === filter.key);
    return facet?.type === 'select' || facet?.type === 'choice'
      ? facetSummary(facet)
      : appliedValues(filter).join(', ');
  })}
  <span
    class="cinder-filter-bar__chip"
    data-cinder-applied=""
    data-cinder-static=""
    data-cinder-disabled={disabled ? '' : undefined}
  >
    <span class="cinder-filter-bar__chip-trigger">
      <span class="cinder-filter-bar__chip-label">{filter.label}:</span>
      <span class="cinder-filter-bar__chip-value">{summary}</span>
    </span>
    <button
      type="button"
      class="cinder-filter-bar__chip-remove"
      {disabled}
      aria-label={`Remove filter: ${filter.label}: ${summary}`}
      onclick={(event) => handleFilterRemove(filter.key, event.currentTarget)}
    >
      <X class="cinder-icon-xs" aria-hidden="true" />
    </button>
  </span>
{/snippet}

<div
  {...rest}
  class={classNames('cinder-filter-bar', className)}
  role="search"
  aria-label={ariaLabel}
  data-cinder-layout={layout}
  data-cinder-folded={foldedKeys.size > 0 ? foldedKeys.size : undefined}
  data-cinder-collapsible={collapsible ? '' : undefined}
  data-cinder-applied-placement={appliedPlacement === 'leading' ? 'leading' : undefined}
  data-cinder-search-position={searchAtStart ? 'start' : 'end'}
  data-disabled={disabled ? '' : undefined}
  {@attach measureWidth}
  bind:this={barElement}
  tabindex="-1"
>
  <div class="cinder-filter-bar__row" bind:this={rowElement}>
    {#if searchVisible && searchAtStart && layout === 'wide'}
      {@render searchField(searchId, true)}
    {/if}

    {#if segments.length > 0}
      {@render segmentsControl()}
    {/if}

    {#if layout === 'narrow'}
      {@render filterMenu(facets, true)}
      <!-- Search stays in the Filter menu too, but a phone must still see that the bar can search,
           so the same icon button the medium form uses sits beside Filter. -->
      {#if searchVisible}
        {@render searchButton()}
      {/if}
    {:else}
      {@render facetControls()}
      {#if searchVisible && !searchAtStart}
        {#if layout === 'wide'}
          {@render searchField(searchId, true)}
        {:else}
          {@render searchButton()}
        {/if}
      {:else if searchVisible && searchAtStart && layout !== 'wide'}
        {@render searchButton()}
      {/if}
    {/if}
  </div>

  <!-- A phone folds every facet into the Filter menu, which would leave an applied filter named
       only by a count. The applied filters stay on screen, each removable, on a line of their own
       under the controls. -->
  {#if layout === 'narrow' && narrowChips.length > 0}
    <div class="cinder-filter-bar__applied" role="group" aria-label="Applied filters">
      {#each narrowChips as filter (filter.key)}
        {@render appliedChip(filter)}
      {/each}
    </div>
  {/if}

  <!-- Always-in-DOM live region for accessible filter count summary.
       Visibility toggled by content, never by {#if}, so the region is
       registered with ATs before text is injected. -->
  <VisuallyHiddenLiveRegion message={summaryMessage} priority="polite" />
</div>
