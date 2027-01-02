<script lang="ts" module>
  export type {
    MultiSelectDirection,
    MultiSelectItem,
    MultiSelectProps,
    MultiSelectSelectionFeedback,
  } from './multi-select.types.ts';
</script>

<script lang="ts" generics="T extends string = string">
  import X from '@lucide/svelte/icons/x';
  import { tick, untrack } from 'svelte';

  import CheckboxIndicatorShell from '@lostgradient/foundation/components/_internal/checkbox-indicator-shell.svelte';
  import { createCommandListState } from '@lostgradient/foundation/components/_internal/create-command-list-state.svelte.ts';
  import {
    groupOptions,
    hasGroupedOptions,
  } from '@lostgradient/foundation/components/_internal/group-options.ts';
  import { createAnchoredOverlay } from '@lostgradient/foundation/_internal/anchored-overlay.svelte.ts';
  import { resolveFieldControl } from '@lostgradient/foundation/_internal/field-control.ts';
  import {
    UNHYDRATED_ATTRIBUTE,
    unhydratedElement,
  } from '@lostgradient/foundation/_internal/unhydrated-element.ts';
  import { getFormFieldContext } from '@lostgradient/foundation/_internal/form-field-context.ts';
  import {
    PHONE_VIEWPORT_BREAKPOINT,
    readViewportBreakpoint,
    useViewportBelow,
  } from '@lostgradient/foundation/_internal/viewport-below.svelte.ts';
  import FormFieldFrame from '@lostgradient/foundation/_internal/form-field-frame.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { createPortalAttachment } from '@lostgradient/portal/components/portal/index.ts';
  import { anchorIsInModalDialog } from '@lostgradient/portal/components/portal/portal.utilities-top-layer.svelte.ts';
  import { findNearestOpenTopLayer } from '@lostgradient/portal/components/portal/portal.utilities.svelte.ts';
  import Tooltip from '@lostgradient/tooltip/components/tooltip/tooltip.svelte';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import type { MultiSelectItem, MultiSelectProps } from './multi-select.types.ts';
  import '@lostgradient/foundation/components/_floating-surface.css';
  import '@lostgradient/foundation/components/_option-group.css';
  import '@lostgradient/foundation/components/_row-item.css';
  import '@lostgradient/foundation/components/_input-frame.css';
  import '@lostgradient/foundation/components/_field-chevron.css';
  import './multi-select.css';

  const CLEAR_LABEL = 'Clear selected items';

  let {
    id,
    // Required by the type. Server markup reads it at once, so an untyped mount without it gets
    // an empty list, as it did when only an open panel read it.
    items = [],
    selectedIds = $bindable([] as NoInfer<T>[]),
    onSelectedIdsChange,
    name,
    label,
    placeholder = 'Select options',
    description,
    error,
    warning,
    disabled,
    readonly = false,
    required,
    filterable = false,
    filter,
    selectionFeedback = 'fixed',
    direction = 'down',
    sheetBelow = PHONE_VIEWPORT_BREAKPOINT,
    size = 'md',
    appearance,
    class: className,
    'aria-describedby': consumerDescribedBy,
  }: MultiSelectProps<T> = $props();

  const context = getFormFieldContext();
  const defaultWarningId = $derived(warning ? `${id}-warning` : undefined);
  const warningId = $derived(
    warning && defaultWarningId === context?.warningId
      ? `${id}-multi-select-warning`
      : defaultWarningId,
  );
  const field = $derived(
    resolveFieldControl({
      id,
      generatedId: id,
      context,
      hasDescription: !!description,
      hasError: !!error,
      localIdNamespace: 'multi-select',
      consumerDescribedBy,
      additionalDescribedBy: [warningId],
      required,
      disabled,
    }),
  );

  const stableLocalErrorId = $derived(
    context?.errorId === `${field.id}-error`
      ? `${field.id}-multi-select-error`
      : `${field.id}-error`,
  );

  const listboxId = $derived(`${id}-listbox`);
  const panelId = $derived(`${id}-popover`);
  const filterId = $derived(`${id}-filter`);
  const filterLabelHintId = $derived(`${id}-filter-label-hint`);
  const labelId = $derived(label ? `${id}-label` : undefined);
  const listboxLabelledBy = $derived(labelId ?? context?.labelId);
  const itemIdSet = $derived(new Set(items.map((item) => item.id)));
  const uniqueSelectedIds = $derived.by(() => {
    const seen = new Set<T>();
    const next: T[] = [];
    for (const selectedId of selectedIds) {
      if (!itemIdSet.has(selectedId) || seen.has(selectedId)) continue;
      seen.add(selectedId);
      next.push(selectedId);
    }
    return next;
  });
  const selectedSet = $derived(new Set(uniqueSelectedIds));
  const selectedCount = $derived(uniqueSelectedIds.length);
  let open = $state(false);
  // False in server HTML and until mount: the options are native checkboxes in a native popover,
  // so a form with no script submits what was checked. At mount they lose their `name`.
  let mounted = $state(false);
  // One panel serves both pages where the browser has popovers. Without them it is kept only
  // while open, as an overlay portaled out of the field.
  const nativePopover = $derived(mounted && 'showPopover' in HTMLElement.prototype);
  // What a person checked in server HTML, read before the template writes over it.
  const checkedBeforeHydration = untrack(() => readServerChecks());
  let query = $state('');
  let reorderAfterReopen = $state(false);
  let openedAtLeastOnce = $state(false);
  let triggerElement = $state<HTMLButtonElement | null>(null);
  let summaryElement = $state<HTMLSpanElement | null>(null);
  let visibleLabelCount = $state<number | null>(null);
  let controlElement = $state<HTMLDivElement | null>(null);
  let clearElement = $state<HTMLButtonElement | null>(null);
  let panelElement = $state<HTMLDivElement | null>(null);
  let filterElement = $state<HTMLInputElement | null>(null);
  let listboxElement = $state<HTMLElement | null>(null);
  let validityProxyElement = $state<HTMLInputElement | null>(null);
  let nativeError = $state('');
  let resetSyncTimeout: ReturnType<typeof setTimeout> | undefined;

  // The panel is portaled out of the DOM subtree it renders in (see
  // `panelPortalAttachment` below) so an ancestor with `overflow: hidden` — or any
  // ancestor establishing a new containing block — cannot clip it. `position: fixed`
  // (via `_floating-surface`/Floating UI) only escapes that containment when the panel
  // is no longer a DOM descendant of the trigger's clipped ancestor. `widthMode:
  // 'match-anchor'` preserves the prior
  // full-trigger-width CSS behavior (`inset-inline: 0`); `direction` maps directly to a
  // Floating UI placement, and `flip` (always active in `createAnchoredOverlay`) upgrades
  // the previous purely author-controlled `direction` into collision-aware placement.
  const sheetBreakpoint = $derived(readViewportBreakpoint(sheetBelow, 'MultiSelect', 'sheetBelow'));
  const narrowViewport = useViewportBelow(() => sheetBreakpoint);
  // Docking is presentation only, so it follows the viewport live; the
  // filter, keyboard, and dismissal owners are the same in either form.
  const sheet = $derived(open && narrowViewport.current && !anchorIsInModalDialog(triggerElement));
  const anchoredOverlay = createAnchoredOverlay({
    open: () => open,
    anchor: () => triggerElement,
    panel: () => panelElement,
    placement: () => (direction === 'up' ? 'top-start' : 'bottom-start'),
    offset: () => 4,
    widthMode: () => 'match-anchor',
  });
  const panelPortalAttachment = createPortalAttachment({
    // Escaping to `document.body` unconditionally would render the panel BEHIND a
    // native <dialog> or open [popover] ancestor's top layer, since regular DOM
    // content can never out-stack the top layer regardless of z-index. Prefer the
    // nearest enclosing open top-layer container (matching Popover/SpeedDial/
    // Navigation) and fall back to document.body only when there isn't one.
    target: () => {
      if (!triggerElement) return document.body;
      try {
        return findNearestOpenTopLayer(triggerElement) ?? document.body;
      } catch {
        return document.body;
      }
    },
    source: () => controlElement,
    inheritAttributes: true,
  });
  const triggerAriaInvalid = $derived(field.ariaInvalid ?? (nativeError ? true : undefined));
  const combinedError = $derived(error || nativeError || undefined);
  const triggerDescribedBy = $derived.by(() => {
    const ids = new Set((field.describedBy ?? '').split(/\s+/).filter(Boolean));
    if (nativeError) ids.add(field.ownErrorId ?? stableLocalErrorId);
    const value = Array.from(ids).join(' ');
    return value === '' ? undefined : value;
  });
  const filterAriaLabelledBy = $derived.by(() => {
    if (!listboxLabelledBy) return filterLabelHintId;
    return `${listboxLabelledBy} ${filterLabelHintId}`;
  });
  const selectedLabels = $derived(
    uniqueSelectedIds.map(
      (selectedId) => items.find((item) => item.id === selectedId)?.label ?? '',
    ),
  );
  const summaryCandidates = $derived(
    selectedLabels.map((_, index) => {
      const count = index + 1;
      const remaining = selectedLabels.length - count;
      return `${selectedLabels.slice(0, count).join(', ')}${remaining ? ` +${remaining}` : ''}`;
    }),
  );
  const summaryText = $derived(
    selectedCount === 0
      ? placeholder
      : visibleLabelCount === null
        ? (summaryCandidates[0] ?? placeholder)
        : visibleLabelCount === 0
          ? `+${selectedCount}`
          : (summaryCandidates[visibleLabelCount - 1] ?? `+${selectedCount}`),
  );

  $effect(() => {
    const summary = summaryElement;
    const candidateLabels = summaryCandidates;
    if (!summary || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const available = summary.clientWidth;
      const candidates = controlElement?.querySelectorAll<HTMLElement>('[data-summary-candidate]');
      let count = 0;
      candidates?.forEach((candidate, index) => {
        if (
          candidate.textContent === candidateLabels[index] &&
          candidate.offsetWidth <= available
        ) {
          count = index + 1;
        }
      });
      visibleLabelCount = count;
    };
    const observer = new ResizeObserver(measure);
    observer.observe(summary);
    controlElement
      ?.querySelectorAll<HTMLElement>('[data-summary-candidate]')
      .forEach((candidate) => {
        observer.observe(candidate);
      });
    measure();
    return () => observer.disconnect();
  });
  const emptyListMessage = $derived(filterable ? 'No matching options' : 'No options');
  // COR-499: one status description outside the listbox, mirroring
  // CommandMenu's `emptyStateId`/`showEmptyState` pattern — a sibling of
  // `<ul role="listbox">`, referenced from it via aria-describedby, never a
  // fake `role="option"` row inside the listbox.
  const emptyStatusId = $derived(`${id}-empty-status`);
  const initialSelectedIds = untrack(() => [...selectedIds]);
  const commandList = createCommandListState(() => listboxId);

  function readServerChecks(): { checked: Set<string>; offered: Set<string> } | undefined {
    if (!unhydratedElement(id, 'button')) return undefined;
    const boxes = document
      .getElementById(`${id}-popover`)
      ?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    if (!boxes) return undefined;
    const checked = new Set<string>();
    const offered = new Set<string>();
    for (const box of boxes) {
      offered.add(box.value);
      if (box.checked) checked.add(box.value);
    }
    return { checked, offered };
  }

  /** Keeps the order already selected, then adds what was newly checked in option order. */
  function adoptServerChecks(entry: { checked: Set<string>; offered: Set<string> }): void {
    const kept = uniqueSelectedIds.filter(
      (selectedId) => !entry.offered.has(selectedId) || entry.checked.has(selectedId),
    );
    const added = items
      .map((item) => item.id)
      .filter((itemId) => entry.checked.has(itemId) && !selectedSet.has(itemId));
    if (added.length === 0 && kept.length === uniqueSelectedIds.length) return;
    setSelectedIds([...kept, ...added]);
  }

  $effect(() => {
    // A panel a person had open keeps its place: it is reopened by the script below.
    // Asked only where popovers exist: elsewhere `:popover-open` is a selector that throws.
    const wasOpen = untrack(
      () =>
        'showPopover' in HTMLElement.prototype &&
        (panelElement?.matches('[popover]:popover-open') ?? false),
    );
    mounted = true;
    untrack(() => {
      if (checkedBeforeHydration) adoptServerChecks(checkedBeforeHydration);
      if (wasOpen) openMenu();
    });
  });

  // The popover's `manual` mode is set in the same update that `open` reaches the DOM, and this
  // runs after it, so the script is the only thing that shows or hides a mounted panel.
  $effect(() => {
    const panel = panelElement;
    if (!nativePopover || !panel) return;
    const shown = panel.matches(':popover-open');
    if (open && !shown) panel.showPopover();
    else if (!open && shown) panel.hidePopover();
  });

  const defaultFilter = (item: MultiSelectItem<T>, nextQuery: string): boolean => {
    if (!nextQuery) return true;
    const q = nextQuery.toLowerCase();
    return (
      item.label.toLowerCase().includes(q) || (item.description?.toLowerCase().includes(q) ?? false)
    );
  };

  const filteredItems = $derived.by(() => {
    if (!filterable) return items;
    const fn = filter ?? defaultFilter;
    return items.filter((item) => fn(item, query));
  });

  const groupOf = (item: MultiSelectItem<T>): string | undefined => item.group;

  // Display order is the single source of truth: option ids, the active option
  // and keyboard navigation all index into this flat list, and the sections
  // below render it in the same order. Sections are established first, from the
  // items as filtered (ungrouped first, then groups by first appearance), and
  // selected items are promoted only within their own section. Promoting before
  // sectioning would let a selection in a later group pull that whole group
  // ahead of earlier ones.
  const visibleItems = $derived.by(() => {
    const shouldPromoteSelected =
      selectionFeedback === 'top' ||
      (selectionFeedback === 'top-after-reopen' && reorderAfterReopen);

    const promote = (section: readonly MultiSelectItem<T>[]): MultiSelectItem<T>[] => {
      if (!shouldPromoteSelected) return [...section];
      const selected: MultiSelectItem<T>[] = [];
      const unselected: MultiSelectItem<T>[] = [];
      for (const item of section) {
        if (selectedSet.has(item.id)) selected.push(item);
        else unselected.push(item);
      }
      return [...selected, ...unselected];
    };

    if (!hasGroupedOptions(filteredItems, groupOf)) return promote(filteredItems);
    return groupOptions(filteredItems, groupOf).sections.flatMap((section) =>
      promote(section.members.map((member) => member.option)),
    );
  });
  const itemSections = $derived(groupOptions(visibleItems, groupOf).sections);

  const activeOptionId = $derived(open ? (commandList.activeItemId ?? undefined) : undefined);
  const activeIndex = $derived(
    commandList.activeItemId === null
      ? -1
      : visibleItems.findIndex((_, index) => `${id}-option-${index}` === commandList.activeItemId),
  );

  function firstEnabledIndex(list: readonly MultiSelectItem<T>[]): number {
    return list.findIndex((item) => !item.disabled);
  }

  function getLastEnabledIndex(list: readonly MultiSelectItem<T>[]): number {
    for (let index = list.length - 1; index >= 0; index -= 1) {
      if (!list[index]?.disabled) return index;
    }
    return -1;
  }

  function openMenu(preferLast = false): void {
    if (field.disabled) return;
    open = true;
    query = '';
    reorderAfterReopen = selectionFeedback === 'top-after-reopen' && openedAtLeastOnce;
    openedAtLeastOnce = true;
    void tick().then(() => {
      const nextIndex = preferLast
        ? getLastEnabledIndex(visibleItems)
        : firstEnabledIndex(visibleItems);
      if (nextIndex >= 0) commandList.setActiveById(`${id}-option-${nextIndex}`);
      if (filterable) filterElement?.focus();
      else listboxElement?.focus();
      return undefined;
    });
  }

  function closeMenu(restoreFocus = true): void {
    open = false;
    query = '';
    if (restoreFocus) triggerElement?.focus();
  }

  function setSelectedIds(next: T[]): void {
    selectedIds = [...next];
    onSelectedIdsChange?.([...next]);
  }

  function toggleItem(item: MultiSelectItem<T>): void {
    if (field.disabled || readonly || item.disabled) return;
    const nextSelectedIds = selectedSet.has(item.id)
      ? uniqueSelectedIds.filter((candidate) => candidate !== item.id)
      : [...uniqueSelectedIds, item.id];
    setSelectedIds(nextSelectedIds);
    if (!open) return;
    queueMicrotask(() => {
      const nextIndex = visibleItems.findIndex((candidate) => candidate.id === item.id);
      if (nextIndex >= 0) commandList.setActiveById(`${id}-option-${nextIndex}`);
    });
  }

  function clearSelection(event?: Event): void {
    event?.stopPropagation();
    if (field.disabled || readonly || selectedIds.length === 0) return;
    setSelectedIds([]);
    triggerElement?.focus();
  }

  function handleListNavigationKeydown(event: KeyboardEvent): void {
    // Fallback-guard, matching Combobox's pattern (CIN-428): in a real
    // browser the capture-phase escape-stack handler (registered via
    // `commandList.bindDismissal` below) runs first and already
    // preventDefault()s + stopPropagation()s — this bails rather than
    // redundantly re-closing an already-closed menu.
    if (event.key === 'Escape' && event.defaultPrevented) return;
    commandList.handleKeydown({
      event,
      onEnter: (itemId) => {
        const index = visibleItems.findIndex(
          (_, candidateIndex) => `${id}-option-${candidateIndex}` === itemId,
        );
        const item = visibleItems[index];
        if (item) toggleItem(item);
      },
      onEscape: closeMenu,
      preventDefaultOnEmptyEnter: true,
    });
    if (event.key === ' ') {
      event.preventDefault();
      const item = visibleItems[activeIndex];
      if (item) toggleItem(item);
    }
  }

  function handleTriggerKeydown(event: KeyboardEvent): void {
    if (field.disabled) return;
    if ((event.key === 'Enter' || event.key === ' ') && !open) {
      event.preventDefault();
      openMenu();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) openMenu();
      else commandList.handleKeydown({ event });
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) openMenu(true);
      else commandList.handleKeydown({ event });
      return;
    }
    if ((event.key === 'Backspace' || event.key === 'Delete') && selectedIds.length > 0) {
      clearSelection(event);
    }
  }

  function handleFilterInput(event: Event): void {
    commandList.resetActiveItem();
    query = (event.currentTarget as HTMLInputElement).value;
  }

  function handleFilterKeydown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if (event.key === ' ') return;
    if (event.key === 'Home' || event.key === 'End') return;
    handleListNavigationKeydown(event);
  }

  function resetToInitialValue(event: Event): void {
    if (resetSyncTimeout !== undefined) clearTimeout(resetSyncTimeout);
    resetSyncTimeout = setTimeout(() => {
      resetSyncTimeout = undefined;
      if (event.defaultPrevented) return;
      // A form reset is the form's doing, so like a native control it reports no change.
      selectedIds = [...initialSelectedIds];
      open = false;
      query = '';
    }, 0);
  }

  function handleProxyInvalid(event: Event): void {
    event.preventDefault();
    nativeError =
      validityProxyElement?.validationMessage ||
      (validityProxyElement?.validity.valueMissing ? 'Please select at least one option.' : '');
    triggerElement?.focus();
  }

  $effect(() => {
    const proxy = validityProxyElement;
    if (!proxy) return;
    proxy.setCustomValidity(
      field.required && uniqueSelectedIds.length === 0 ? 'Please select at least one option.' : '',
    );
    if (proxy.validationMessage === '') nativeError = '';
  });

  $effect(() => {
    const proxy = validityProxyElement;
    if (proxy === null) return;
    const form = proxy.form;
    form?.addEventListener('reset', resetToInitialValue);
    return () => {
      form?.removeEventListener('reset', resetToInitialValue);
      if (resetSyncTimeout !== undefined) {
        clearTimeout(resetSyncTimeout);
        resetSyncTimeout = undefined;
      }
    };
  });

  $effect(() => {
    const listbox = listboxElement;
    if (!listbox) return;
    const optionNodes = Array.from(listbox.querySelectorAll<HTMLElement>('[role="option"]'));
    commandList.syncItems(
      visibleItems.flatMap((item, index) => {
        const node = optionNodes[index];
        return node
          ? [
              {
                id: `${id}-option-${index}`,
                node,
                getValue: () => item.id,
                getOnselect: () => () => toggleItem(item),
                getDisabled: () => !!item.disabled,
              },
            ]
          : [];
      }),
    );
  });

  $effect(() => {
    if (!open) return;
    return commandList.bindDismissal({
      isOpen: () => open,
      isInside: (target) => !!controlElement?.contains(target) || !!panelElement?.contains(target),
      onDismiss: closeMenu,
    });
  });

  $effect(() => {
    if (!open) return;
    commandList.scrollActiveItemIntoView();
  });
</script>

{#snippet itemRow(item: MultiSelectItem<T>, index: number)}
  {const selected = $derived(selectedSet.has(item.id))}
  <!-- A disabled option that is already selected, and a read-only field, still submit with no
       script: their checkboxes are inert rather than disabled. -->
  {const locked = $derived(readonly || !!item.disabled)}
  <li
    id="{id}-option-{index}"
    role={mounted ? 'option' : undefined}
    class="cinder-_option-row cinder-multi-select__option"
    aria-selected={mounted ? selected : undefined}
    aria-disabled={item.disabled || undefined}
    data-cinder-active={activeIndex === index || undefined}
    onmousedown={(event) => {
      event.preventDefault();
      if (item.disabled) return;
      commandList.setActiveById(`${id}-option-${index}`);
      toggleItem(item);
    }}
    onmouseenter={() => {
      if (item.disabled) return;
      commandList.setActiveById(`${id}-option-${index}`);
    }}
    onclick={(event) => {
      // Mounted, the row's own press toggles it, so its label must not toggle the box again.
      if (mounted) event.preventDefault();
    }}
  >
    <label class="cinder-multi-select__option-content">
      <CheckboxIndicatorShell class="cinder-multi-select__checkbox-indicator">
        {#snippet control()}
          <input
            type="checkbox"
            class="cinder-checkbox cinder-checkbox--indicator cinder-multi-select__checkbox-box"
            name={mounted ? undefined : name}
            value={item.id}
            checked={selected}
            disabled={field.disabled || (!!item.disabled && !selected)}
            inert={mounted || locked}
            aria-hidden={mounted ? 'true' : undefined}
            tabindex={mounted || locked ? -1 : undefined}
            data-cinder-checked={(mounted && selected) || undefined}
            data-cinder-disabled={field.disabled || locked || undefined}
          />
        {/snippet}
      </CheckboxIndicatorShell>
      <span class="cinder-multi-select__option-text">
        <span class="cinder-multi-select__option-label">{item.label}</span>
        {#if item.description}
          <span class="cinder-multi-select__option-description">{item.description}</span>
        {/if}
      </span>
    </label>
  </li>
{/snippet}

{#snippet multiSelectControl()}
  <div bind:this={controlElement} class="cinder-multi-select__control">
    <!-- svelte-ignore a11y_role_supports_aria_props_implicit (the focusable picker trigger intentionally mirrors invalid state for assistive tech) -->
    <button
      bind:this={triggerElement}
      type="button"
      {id}
      {...{ [UNHYDRATED_ATTRIBUTE]: mounted ? undefined : '' }}
      popovertarget={mounted ? undefined : panelId}
      class="cinder-_input-frame cinder-multi-select__trigger"
      data-cinder-size={size}
      data-cinder-appearance={appearance}
      disabled={field.disabled}
      aria-invalid={triggerAriaInvalid}
      aria-describedby={triggerDescribedBy}
      aria-haspopup={mounted ? 'listbox' : undefined}
      aria-expanded={mounted ? open : undefined}
      aria-controls={listboxId}
      data-cinder-invalid={triggerAriaInvalid ? 'true' : undefined}
      data-cinder-open={open || undefined}
      data-cinder-has-clear={(selectedCount > 0 && !field.disabled && !readonly) || undefined}
      data-cinder-readonly={readonly || undefined}
      onclick={() => (open ? closeMenu() : openMenu())}
      onkeydown={handleTriggerKeydown}
    >
      <span
        bind:this={summaryElement}
        class="cinder-multi-select__summary"
        data-cinder-empty={selectedCount === 0 || undefined}
        title={selectedLabels.join(', ')}
      >
        {summaryText}
      </span>
      <span class="cinder-_field-chevron cinder-multi-select__chevron" aria-hidden="true"></span>
    </button>
    <span class="cinder-multi-select__measurement-container" aria-hidden="true">
      {#each summaryCandidates as candidate, index (index)}
        <span class="cinder-multi-select__summary-measure" data-summary-candidate>{candidate}</span>
      {/each}
    </span>

    {#if selectedCount > 0 && !field.disabled && !readonly}
      <button
        bind:this={clearElement}
        type="button"
        class="cinder-multi-select__clear"
        aria-label={CLEAR_LABEL}
        onclick={clearSelection}
      >
        <X size={16} strokeWidth={2} aria-hidden="true" />
      </button>
      <Tooltip text={CLEAR_LABEL} describe={false} triggerRef={clearElement} />
    {/if}

    {#if !mounted || nativePopover || open}
      <div
        bind:this={panelElement}
        {@attach mounted && !nativePopover ? panelPortalAttachment : undefined}
        id={panelId}
        popover={!mounted ? 'auto' : nativePopover ? 'manual' : undefined}
        class="cinder-_floating-surface cinder-multi-select__panel cinder-anchored-fits-space cinder-anchored-covers-when-cramped"
        data-cinder-direction={direction}
        data-cinder-placement={open ? anchoredOverlay.resolvedPlacement : undefined}
        data-cinder-position-ready={open ? anchoredOverlay.positionReady : undefined}
        data-cinder-sheet={sheet ? 'docked' : undefined}
        style={sheet || !open ? undefined : anchoredOverlay.positionStyle}
        data-cinder-open={open || undefined}
      >
        <!-- Once the list has left its trigger, the field's label heads it so the person can tell
             which control it belongs to. Hidden from assistive technology: the listbox already
             takes its name from the label. -->
        {#if sheet}
          <!-- A visible way out: ticking several options leaves a phone person with only the scrim
               or Escape to dismiss the sheet. -->
          <div class="cinder-multi-select__sheet-header">
            {#if label}
              <div class="cinder-multi-select__sheet-title" aria-hidden="true">{label}</div>
            {/if}
            <Button
              variant="ghost-accent"
              size="sm"
              class="cinder-multi-select__sheet-done"
              onclick={() => closeMenu()}>Done</Button
            >
          </div>
        {/if}
        {#if filterable && mounted}
          <input
            bind:this={filterElement}
            id={filterId}
            class="cinder-_input-frame cinder-multi-select__filter"
            type="text"
            role="combobox"
            placeholder="Filter options"
            value={query}
            aria-labelledby={filterAriaLabelledBy}
            aria-autocomplete="list"
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-readonly={readonly || undefined}
            {readonly}
            aria-controls={listboxId}
            aria-activedescendant={activeOptionId}
            oninput={handleFilterInput}
            onkeydown={handleFilterKeydown}
          />
        {/if}
        <!-- svelte-ignore a11y_no_noninteractive_tabindex (it has a tabindex only once mounted, when it is a listbox) -->
        <ul
          bind:this={listboxElement}
          id={listboxId}
          role={mounted ? 'listbox' : undefined}
          class="cinder-multi-select__listbox cinder-anchored-scroller"
          aria-multiselectable={mounted ? 'true' : undefined}
          aria-labelledby={listboxLabelledBy}
          aria-label={listboxLabelledBy ? undefined : 'Options'}
          aria-required={(mounted && field.required) || undefined}
          aria-readonly={(mounted && readonly) || undefined}
          aria-activedescendant={filterable ? undefined : activeOptionId}
          aria-describedby={visibleItems.length === 0 ? emptyStatusId : undefined}
          tabindex={mounted ? (filterable ? -1 : 0) : undefined}
          onkeydown={handleListNavigationKeydown}
        >
          {#each itemSections as section (section.group ?? '')}
            {#if section.group === undefined}
              {#each section.members as member (member.option.id)}
                {@render itemRow(member.option, member.index)}
              {/each}
            {:else}
              <li role="presentation" class="cinder-_option-group">
                <div role="presentation" class="cinder-_option-group__heading cinder-group-label">
                  <span id="{id}-group-{section.sectionIndex}" class="cinder-_option-group__label"
                    >{section.group}</span
                  >
                  <span class="cinder-_option-group__count" aria-hidden="true"
                    >{section.members.length}</span
                  >
                </div>
                <ul
                  role="group"
                  class="cinder-_option-group__options"
                  aria-labelledby="{id}-group-{section.sectionIndex}"
                >
                  {#each section.members as member (member.option.id)}
                    {@render itemRow(member.option, member.index)}
                  {/each}
                </ul>
              </li>
            {/if}
          {/each}
        </ul>
        <!--
          COR-499: zero role="option" elements when visibleItems is empty —
          the {:else} fake disabled option row above is gone. This status is
          the one visible-and-announced description, a sibling of the listbox
          (never nested inside it), matching CommandMenu's own empty-state
          div (command-menu.svelte's `emptyStateId`/`showEmptyState`).
        -->
        {#if visibleItems.length === 0}
          <div id={emptyStatusId} class="cinder-multi-select__empty" role="status">
            {emptyListMessage}
          </div>
        {/if}
      </div>
    {/if}
  </div>

  {#if filterable}
    <span id={filterLabelHintId} class="cinder-multi-select__sr-status">Filter options</span>
  {/if}

  {#if mounted}
    <input
      bind:this={validityProxyElement}
      type="text"
      tabindex="-1"
      aria-hidden="true"
      class="cinder-multi-select__validation-proxy"
      value={selectedCount > 0 ? 'selected' : ''}
      required={field.required}
      disabled={field.disabled}
      oninvalid={handleProxyInvalid}
    />
  {/if}

  {#if name && mounted}
    {#each uniqueSelectedIds as selectedId (selectedId)}
      <input type="hidden" {name} value={selectedId} disabled={field.disabled} />
    {/each}
  {/if}
{/snippet}

{#snippet warningMessage()}
  {#if warning}
    <p id={warningId} class="cinder-multi-select__warning">{warning}</p>
  {/if}
{/snippet}

<!-- FormFieldFrame keeps the error node mounted by default so the live region
     is registered before text is injected; freshly-mounted aria-live nodes
     are not reliably announced by NVDA/JAWS. `message` is passed unconditionally
     (the snippet guards its own content with `{#if warning}`) rather than
     `warning ? warningMessage : undefined` — Svelte 5 does not reliably
     re-toggle a child's `{#if messageProp}` when a snippet-typed prop's
     presence itself (not just content read inside the snippet) changes
     reactively across renders. -->
<FormFieldFrame
  id={field.id}
  {label}
  {description}
  error={combinedError}
  required={field.required}
  disabled={field.disabled}
  class={classNames('cinder-multi-select', className)}
  labelClass="cinder-multi-select__label"
  descriptionClass="cinder-multi-select__description"
  errorClass="cinder-multi-select__error"
  descriptionId={field.ownDescriptionId}
  errorId={field.ownErrorId ?? stableLocalErrorId}
  control={multiSelectControl}
  message={warningMessage}
/>
