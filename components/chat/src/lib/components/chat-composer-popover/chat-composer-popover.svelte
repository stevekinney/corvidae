<script lang="ts" module>
  export type {
    ChatComposerPopoverComposerProps,
    ChatComposerPopoverItem,
    ChatComposerPopoverItemSnippetContext,
    ChatComposerPopoverProps,
    ChatComposerPopoverSelection,
    ChatComposerPopoverSource,
    ChatComposerPopoverTriggerMatch,
  } from './chat-composer-popover.types.ts';
  export {
    filterFuzzySubsequence,
    fuzzySubsequenceScore,
    type FuzzyFilterItem,
    type FuzzyFilterResult,
  } from './chat-composer-popover-filter.ts';
</script>

<script lang="ts" generics="TItem extends ChatComposerPopoverItem">
  import {
    CommandMenu,
    detectTrigger as detectCommandTrigger,
    CommandItem,
  } from '@lostgradient/cinder';
  import { onDestroy, tick } from 'svelte';
  import { filterFuzzySubsequence } from './chat-composer-popover-filter.ts';
  import type {
    ChatComposerPopoverComposerProps,
    ChatComposerPopoverItem,
    ChatComposerPopoverProps,
    ChatComposerPopoverSelection,
    ChatComposerPopoverTriggerMatch,
  } from './chat-composer-popover.types.ts';
  import './chat-composer-popover.css';

  let {
    id,
    value = $bindable(''),
    items: itemDefinitions = [],
    sources = [],
    triggers = ['/', '@'],
    label = 'Composer suggestions',
    placement = 'top-start',
    // The composer's field sits inside its pill, so a gap measured from the field would leave the
    // list resting on the pill's focus ring; 12 clears the pill's padding, ring and shadow.
    offset = 12,
    composer,
    item,
    empty,
    detectTrigger,
    filter = filterFuzzySubsequence,
    onSelect,
    onDismiss,
  }: ChatComposerPopoverProps<TItem> = $props();

  let open = $state(false);
  // The composer: a textarea or input, or a rich text editor (Chat's composer), whose caret is
  // taken to be at the end of its text.
  let anchor = $state<HTMLElement | null>(null);
  let caretIndex = $state(0);
  const listboxId = $derived(`${id}-listbox`);
  let activeItemId = $state<string | null>(null);
  let activeSelectionValue: string | null = null;
  let activeMatch = $state<ChatComposerPopoverTriggerMatch | null>(null);
  let composerSyncTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSyncedValue = $state(value);
  let suppressNextValueSync = false;
  let suppressCommittedSelectionSync = false;
  let sourceRequestId = 0;
  let loadingSources = $state(false);
  let sourceGeneration = $state(0);
  let sourceGroups = $state<Array<{ id: string; label: string; items: readonly TItem[] }>>([]);

  const emptyContent = $derived(empty);
  const query = $derived(activeMatch?.query ?? '');
  const trigger = $derived(activeMatch?.trigger ?? triggers[0] ?? '/');
  const filteredItems = $derived.by(() => {
    if (!activeMatch) return [] as Array<{ item: TItem; selectionValue: string }>;
    const staticItems = filter(itemDefinitions, activeMatch.query, activeMatch.trigger).map(
      (definition, index) => ({
        item: definition,
        selectionValue: JSON.stringify(['static', index, definition.value]),
      }),
    );
    const sourcedItems = sourceGroups.flatMap((group) =>
      group.items.map((candidate, index) => ({
        item: candidate,
        selectionValue: JSON.stringify([group.id, index, candidate.value]),
      })),
    );
    return [...staticItems, ...sourcedItems];
  });

  $effect(() => {
    const match = activeMatch;
    const requestId = ++sourceRequestId;
    if (!match || sources.length === 0) {
      sourceGroups = [];
      loadingSources = false;
      return;
    }

    loadingSources = true;
    sourceGroups = [];
    const resolvedGroups = new Map<
      string,
      { id: string; label: string; items: readonly TItem[] }
    >();
    let pendingSourceCount = sources.length;

    for (const source of sources) {
      void (async () => {
        try {
          const candidates = await source.load({ query: match.query, trigger: match.trigger });
          const filtered = filter(candidates, match.query, match.trigger);
          const limit = Math.max(0, Math.floor(source.limit ?? filtered.length));
          resolvedGroups.set(source.id, {
            id: source.id,
            label: source.label,
            items: filtered.slice(0, limit),
          });
        } catch {
          resolvedGroups.delete(source.id);
        }
        if (requestId !== sourceRequestId) return;
        const preservedSelectionValue = activeSelectionValue;
        sourceGroups = sources.flatMap((candidate) => {
          const group = resolvedGroups.get(candidate.id);
          return group ? [group] : [];
        });
        pendingSourceCount -= 1;
        loadingSources = pendingSourceCount > 0;
        sourceGeneration += 1;
        if (preservedSelectionValue) {
          await tick();
          if (requestId !== sourceRequestId) return;
          const optionIndex = filteredItems.findIndex(
            (candidate) => candidate.selectionValue === preservedSelectionValue,
          );
          const option = Array.from(
            document.getElementById(listboxId)?.querySelectorAll<HTMLElement>('[role="option"]') ??
              [],
          )[optionIndex];
          option?.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
        }
      })();
    }
  });

  const composerProps = $derived({
    composerRole: 'combobox',
    composerAriaExpanded: open,
    composerAriaControls: open ? listboxId : undefined,
    composerAriaActiveDescendant: open ? (activeItemId ?? undefined) : undefined,
    composerAriaAutocomplete: 'list',
    onComposerInput: handleComposerInput,
    oncomposerkeydown: handleComposerKeydown,
    oncomposerselectionchange: handleComposerSelectionChange,
    oncomposerblur: handleComposerBlur,
  } satisfies ChatComposerPopoverComposerProps);

  function isTextControl(
    element: EventTarget | null,
  ): element is HTMLTextAreaElement | HTMLInputElement {
    return element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement;
  }

  function getComposerElement(event: Event): HTMLElement | null {
    const target = event.currentTarget ?? event.target;
    if (isTextControl(target)) return target;
    if (target instanceof HTMLElement && target.getAttribute('contenteditable') === 'true') {
      return target;
    }
    return null;
  }

  /** The caret's viewport rectangle in a rich text editor, or null when it has none there. */
  function editorCaretRect(element: HTMLElement): DOMRectReadOnly | null {
    const selection = element.ownerDocument.getSelection();
    if (!selection || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    if (!element.contains(range.endContainer)) return null;
    const caret = range.cloneRange();
    caret.collapse(false);
    const rect = caret.getClientRects()[0] ?? caret.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0 ? rect : null;
  }

  /**
   * The menu's anchor: a text control with its caret offset, or, for a rich text editor, a caret
   * source the menu measures itself.
   */
  const menuAnchor = $derived.by(() => {
    if (anchor === null || isTextControl(anchor)) return { anchor, caretIndex };
    const element = anchor;
    return { anchor: { element, getCaretRect: () => editorCaretRect(element) } };
  });

  /** The composer's text: a text control's own value, or the last value it reported. */
  function textOf(composerElement: HTMLElement): string {
    return isTextControl(composerElement) ? composerElement.value : value;
  }

  /** The composer's selection in `text`; a rich text editor's is taken to be at the end. */
  function selectionOf(composerElement: HTMLElement | null, text: string): [number, number] {
    if (!isTextControl(composerElement)) return [text.length, text.length];
    const start = composerElement.selectionStart ?? text.length;
    return [start, composerElement.selectionEnd ?? start];
  }

  function findTriggerMatch(
    text: string,
    selectionStart: number,
    selectionEnd: number,
  ): ChatComposerPopoverTriggerMatch | null {
    if (detectTrigger) return detectTrigger(text, selectionStart, selectionEnd);

    return triggers.reduce<ChatComposerPopoverTriggerMatch | null>((nearest, triggerChar) => {
      const match = detectCommandTrigger({ text, selectionStart, selectionEnd, triggerChar });
      if (!match || (nearest && nearest.start >= match.start)) return nearest;
      return { ...match, trigger: triggerChar };
    }, null);
  }

  function updateFromComposer(composerElement: HTMLElement | null, nextValue: string): void {
    if (composerElement) anchor = composerElement;

    const [selectionStart, selectionEnd] = selectionOf(composerElement, nextValue);
    lastSyncedValue = nextValue;
    value = nextValue;
    caretIndex = selectionEnd;
    activeMatch = findTriggerMatch(nextValue, selectionStart, selectionEnd);
    const wasOpen = open;
    open = activeMatch !== null && anchor !== null;
    if (!open) {
      activeItemId = null;
      activeSelectionValue = null;
      if (wasOpen) onDismiss?.();
    }
  }

  /** Sync bound composer value/caret only, without reopening/dismissing from trigger analysis. */
  function syncComposerValueAndCaret(composerElement: HTMLElement | null, nextValue: string): void {
    if (composerElement) anchor = composerElement;
    lastSyncedValue = nextValue;
    value = nextValue;
    caretIndex = composerElement ? selectionOf(composerElement, nextValue)[1] : caretIndex;
  }

  function dismiss({ restoreFocus = true }: { restoreFocus?: boolean } = {}): void {
    if (!open && !activeMatch && !activeItemId) return;
    clearComposerSyncTimer();
    open = false;
    activeItemId = null;
    activeSelectionValue = null;
    activeMatch = null;
    if (restoreFocus) anchor?.focus();
    onDismiss?.();
  }

  function handleComposerInput(nextValue: string, event?: Event): void {
    const composerElement = event ? getComposerElement(event) : anchor;
    const isProgrammaticWriteBack = !event;
    if (isProgrammaticWriteBack && suppressCommittedSelectionSync) {
      // Selection commits written back through Chat.setComposerValue() or a
      // textarea host report the new value without a DOM input event. Only suppress that
      // specific programmatic write-back so the committed item can keep a
      // trigger prefix like `/stop` without immediately reopening the menu.
      syncComposerValueAndCaret(composerElement, nextValue);
      return;
    }
    suppressNextValueSync = false;
    updateFromComposer(composerElement, nextValue);
  }

  function handleComposerSelectionChange(event: Event): void {
    const composerElement = getComposerElement(event);
    if (!composerElement) return;
    if (suppressCommittedSelectionSync) {
      syncComposerValueAndCaret(composerElement, textOf(composerElement));
      return;
    }
    // Only clear the external-value suppression once we know this selection
    // event came from the composer we track; unrelated/null targets are a no-op.
    suppressNextValueSync = false;
    syncComposerSelectionAfterNativeNavigation(composerElement);
  }

  function handleComposerBlur(event: FocusEvent): void {
    if (event.currentTarget === anchor) {
      dismiss({ restoreFocus: false });
    }
  }

  function syncComposerSelectionAfterNativeNavigation(composerElement: HTMLElement): void {
    clearComposerSyncTimer();
    composerSyncTimer = setTimeout(() => {
      composerSyncTimer = null;
      updateFromComposer(composerElement, textOf(composerElement));
    }, 0);
  }

  function clearComposerSyncTimer(): void {
    if (composerSyncTimer === null) return;
    clearTimeout(composerSyncTimer);
    composerSyncTimer = null;
  }

  function handleComposerKeydown(event: KeyboardEvent): void {
    const composerElement = getComposerElement(event);

    if (composerElement) {
      anchor = composerElement;
      caretIndex = selectionOf(composerElement, value)[1];
    }

    if (!open || event.isComposing || event.keyCode === 229) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
      return;
    }

    if (
      event.key === 'Tab' &&
      !event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      const activeOption = activeItemId ? document.getElementById(activeItemId) : null;
      const optionIndex = activeOption
        ? Array.from(activeOption.parentElement?.querySelectorAll('[role="option"]') ?? []).indexOf(
            activeOption,
          )
        : -1;
      const activeItem = filteredItems[optionIndex];
      if (activeItem) {
        event.preventDefault();
        event.stopPropagation();
        handleSelect({ value: activeItem.selectionValue, query });
      }
      return;
    }

    const isNavigationKey =
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'ArrowLeft' ||
      event.key === 'ArrowRight' ||
      event.key === 'Home' ||
      event.key === 'End';
    const isMenuNavigationKey =
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'Home' ||
      event.key === 'End';
    const isModifiedNavigation =
      isNavigationKey && (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey);

    if ((isMenuNavigationKey && !isModifiedNavigation) || (event.key === 'Enter' && activeItemId)) {
      event.preventDefault();
    }

    if (composerElement && isNavigationKey && (isModifiedNavigation || !isMenuNavigationKey)) {
      syncComposerSelectionAfterNativeNavigation(composerElement);
    }
  }

  onDestroy(() => {
    sourceRequestId += 1;
    clearComposerSyncTimer();
  });

  $effect(() => {
    if (value === lastSyncedValue) return;
    if (suppressNextValueSync) {
      suppressNextValueSync = false;
      lastSyncedValue = value;
      return;
    }
    updateFromComposer(anchor, value);
  });

  function handleStateChange(state: { activeItemId: string | null }): void {
    activeItemId = state.activeItemId;
    if (!state.activeItemId || typeof document === 'undefined') return;
    const activeOption = document.getElementById(state.activeItemId);
    const optionIndex = activeOption
      ? Array.from(activeOption.parentElement?.querySelectorAll('[role="option"]') ?? []).indexOf(
          activeOption,
        )
      : -1;
    activeSelectionValue = filteredItems[optionIndex]?.selectionValue ?? null;
  }

  function handleSelect(selection: { value: string; query: string }): void {
    const selectedRow = filteredItems.find(
      (candidate) => candidate.selectionValue === selection.value,
    );
    if (!selectedRow || !activeMatch) return;
    const selectedItem = selectedRow.item;

    const detail: ChatComposerPopoverSelection<TItem> = {
      item: selectedItem,
      value: selectedItem.value,
      query: activeMatch.query,
      trigger: activeMatch.trigger,
      range: {
        start: activeMatch.start,
        end: activeMatch.end,
      },
    };

    open = false;
    activeItemId = null;
    activeSelectionValue = null;
    activeMatch = null;
    anchor?.focus();
    suppressNextValueSync = true;
    suppressCommittedSelectionSync = true;
    queueMicrotask(() => {
      suppressNextValueSync = false;
      suppressCommittedSelectionSync = false;
    });
    onSelect?.(detail);
  }
</script>

{@render composer(composerProps)}

{#key sourceGeneration}
  <CommandMenu
    bind:open
    {...menuAnchor}
    {query}
    {placement}
    {offset}
    {label}
    {listboxId}
    class="chat-composer-popover"
    onSelect={handleSelect}
    onDismiss={() => dismiss({ restoreFocus: false })}
    onStateChange={handleStateChange}
  >
    {#snippet items()}
      {#each filter(itemDefinitions, query, trigger) as command, commandIndex (`static-${commandIndex}-${command.value}`)}
        <CommandItem
          value={JSON.stringify(['static', commandIndex, command.value])}
          disabled={command.disabled === true}
          description={item ? '' : (command.description ?? '')}
          accessibleLabel={command.description
            ? `${command.label}, ${command.description}`
            : command.label}
          selectionMode="parent"
        >
          {#if item}
            {@render item({ item: command, query, trigger })}
          {:else}
            {command.label}
          {/if}
        </CommandItem>
      {/each}
      {#each sourceGroups as group (group.id)}
        {#if group.items.length > 0}
          {#each group.items as command, commandIndex (`${group.id}-${commandIndex}-${command.value}`)}
            <CommandItem
              value={JSON.stringify([group.id, commandIndex, command.value])}
              disabled={command.disabled === true}
              description={item ? '' : (command.description ?? '')}
              accessibleLabel={`${group.label}: ${command.description ? `${command.label}, ${command.description}` : command.label}`}
              selectionMode="parent"
            >
              {#if commandIndex === 0}
                <span class="chat-composer-popover__group-label">{group.label}</span>
              {/if}
              {#if item}
                {@render item({ item: command, query, trigger })}
              {:else}
                {command.label}
              {/if}
            </CommandItem>
          {/each}
        {/if}
      {/each}
    {/snippet}

    {#snippet empty()}
      {#if loadingSources}
        Loading suggestions
      {:else if emptyContent}
        {@render emptyContent()}
      {:else}
        No suggestions
      {/if}
    {/snippet}
  </CommandMenu>
{/key}
