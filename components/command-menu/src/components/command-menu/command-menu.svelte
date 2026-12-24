<script lang="ts" module>
  export type {
    CommandMenuCaretSource,
    CommandMenuCompletion,
    CommandMenuProps,
    CommandMenuSelection,
    CommandMenuState,
    CommandMenuTriggerMatch,
  } from './command-menu.types.ts';
  export { detectTrigger } from './command-menu-trigger.ts';
</script>

<script lang="ts">
  import type { CommandMenuProps } from './command-menu.types.ts';
  import { getCaretRect } from './caret-rect.svelte.ts';
  import { isCaretSource } from './command-menu-anchor.ts';
  import { applyHostAttributes } from './command-menu-host-semantics.ts';
  import {
    computeGhostOverlayFontStyle,
    createInlineCompletionState,
  } from './command-menu-inline-completion.svelte.ts';
  import type { VirtualElement } from '@floating-ui/dom';
  import { untrack } from 'svelte';
  import { on } from 'svelte/events';

  import { createAnchoredOverlay } from '@lostgradient/foundation/_internal/anchored-overlay.svelte.ts';
  import { pushEscapeHandler } from '@lostgradient/foundation/_internal/overlay.ts';
  import { isRightToLeftElement } from '@lostgradient/foundation/_internal/text-direction.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { setCommandListContext } from '@lostgradient/foundation/components/_internal/command-list-context.ts';
  import { createCommandListState } from '@lostgradient/foundation/components/_internal/create-command-list-state.svelte.ts';
  import { createPortalAttachment } from '@lostgradient/portal/components/portal/index.ts';
  import '@lostgradient/foundation/components/_floating-surface.css';
  import '@lostgradient/kbd/components/kbd/kbd.css';
  import '../command-item/command-item.css';
  import './command-menu.css';

  const fallbackListboxId = $props.id();

  let {
    listboxId = fallbackListboxId,
    open = $bindable(false),
    anchor,
    caretIndex: caretIndexProp,
    query = $bindable(''),
    items,
    empty,
    placement = 'bottom-start',
    offset = 6,
    label = 'Commands',
    onSelect,
    onComplete,
    onOpenChange,
    onDismiss,
    onStateChange,
    class: className,
  }: CommandMenuProps = $props();

  function setOpen(nextOpen: boolean): void {
    if (open === nextOpen) return;
    open = nextOpen;
    onOpenChange?.(nextOpen);
  }

  // The anchor is a text field or a caret source (a `contenteditable` host that supplies its own
  // caret rectangle). Everything that attaches to the DOM (key listeners, the combobox
  // attributes, the portal's inherited attributes, the outside-pointerdown check) keys on
  // `anchorElement`, which keeps its identity when a caret source object is replaced with one for
  // the same element, so a new caret rectangle never re-attaches listeners or resets an IME
  // composition. Only the caret rectangle and the dismissal latch read the source itself.
  const caretSource = $derived(anchor && isCaretSource(anchor) ? anchor : null);
  const fieldAnchor = $derived(anchor && !isCaretSource(anchor) ? anchor : null);
  const anchorElement = $derived<HTMLElement | null>(fieldAnchor ?? caretSource?.element ?? null);
  const usesCaretSource = $derived(caretSource !== null);

  const portalAttachment = createPortalAttachment({
    target: () => document.body,
    inheritAttributes: true,
    source: () => anchorElement,
  });

  let mounted = $state(false);
  let listElement: HTMLElement | undefined = $state();
  // Bumped by every anchor selection/scroll/resize event the ghost-text
  // wiring below cares about — DOM properties like `selectionEnd` aren't
  // reactive on their own, so derived reads that need to stay live on plain
  // caret movement (not just prop changes) take a dependency on this.
  let selectionGeneration = $state(0);
  let composing = $state(false);
  // What the Escape latch keys on. A text field latches on its value and selection. A caret
  // source cannot expose either, so it latches on the caret rectangle's top-left corner
  // (`rectKey`): the latch lifts as soon as the caret moves.
  let dismissedTrigger: {
    anchor: HTMLElement;
    value: string;
    caretIndex: number;
    selectionStart: number | null;
    selectionEnd: number | null;
    rectKey: string | null;
  } | null = $state(null);
  const commandList = createCommandListState(() => listboxId);

  const showEmpty = $derived(
    mounted && open && commandList.registrationsReady && commandList.registrations.length === 0,
  );
  // Only render an aria-describedby/geometry hook when the empty state is
  // actually rendered (showEmpty AND an `empty` snippet was passed) — a
  // dangling aria-describedby pointing at a nonexistent id is invalid ARIA.
  const showEmptyState = $derived(showEmpty && Boolean(empty));
  const emptyStateId = $derived(`${commandList.listboxId}-empty`);
  // Optional-with-derivation (see command-menu.a11y.md): a consumer that
  // doesn't already track trigger-relative caret state can omit this prop
  // entirely and read the anchor's live selection instead.
  const caretIndex = $derived.by(() => {
    if (caretIndexProp !== undefined) return caretIndexProp;
    void selectionGeneration;
    return fieldAnchor?.selectionEnd ?? 0;
  });
  const caretAnchor = $derived.by<VirtualElement | null>(() => {
    const source = caretSource;
    if (source) {
      // A new virtual element on every selection generation makes the overlay read the rectangle
      // again; `contextElement` lets floating-ui follow the host's scroll ancestors.
      void selectionGeneration;
      return {
        contextElement: source.element,
        getBoundingClientRect() {
          return source.getCaretRect() ?? source.element.getBoundingClientRect();
        },
      };
    }
    const field = fieldAnchor;
    const currentCaretIndex = caretIndex;
    if (!field) return null;
    return {
      getBoundingClientRect() {
        return getCaretRect(field, currentCaretIndex) ?? field.getBoundingClientRect();
      },
    };
  });

  /**
   * What identifies a caret source's trigger for the Escape latch: the caret rectangle's top-left
   * corner, or the host's `query` for a host that reports no rectangle. `null` for a text field,
   * which latches on its own value and selection instead. The `query` is no key while a rectangle
   * exists because a host clears it when the menu is dismissed, which would lift the latch at
   * once.
   */
  function readCaretRectKey(): string | null {
    if (!caretSource) return null;
    const rect = caretSource.getCaretRect();
    return rect ? `${rect.left}:${rect.top}` : `query:${query}`;
  }

  const anchoredOverlay = createAnchoredOverlay({
    open: () => open,
    anchor: () => caretAnchor,
    panel: () => listElement,
    placement: () => placement,
    offset: () => offset,
    widthMode: () => 'content',
    // CIN-332: this menu's height tracks its filtered result count, and `autoUpdate`
    // re-runs positioning on every resize. With `flip` free to re-decide each time, a
    // list that shrinks past the fit threshold flips the whole surface across the caret
    // and back as the query narrows and widens. Locking holds the placement resolved on
    // open, so the anchored edge stays put while the list changes size.
    lockPlacement: () => true,
    // Locking gives up the flip rescue, so the panel has to degrade by shrinking when it
    // runs out of room below the caret. `size` caps it to the space actually available;
    // `.cinder-command-menu` already sets `overflow-y: auto`, so the list scrolls inside
    // that cap. The 20rem ceiling mirrors the `max-block-size` in command-menu.css —
    // keep the two in step.
    size: () => true,
    sizeMaxBlockSize: () => '20rem',
  });

  // ---------------------------------------------------------------------
  // Ghost-text inline completion (see command-menu.a11y.md for the recorded
  // decisions). `createInlineCompletionState` owns whether to show ghost
  // text and what it says; everything below is this component's DOM-facing
  // half — live caret-end tracking, the active item's raw value, and the
  // overlay's own position/font styling.
  // ---------------------------------------------------------------------
  const caretAtFieldEnd = $derived.by(() => {
    void selectionGeneration;
    void query;
    const currentAnchor = fieldAnchor;
    if (!currentAnchor) return false;
    return (
      currentAnchor.selectionStart === currentAnchor.selectionEnd &&
      currentAnchor.selectionEnd === currentAnchor.value.length
    );
  });

  const activeValue = $derived.by(() => {
    const id = open ? commandList.activeItemId : null;
    if (id === null) return null;
    const record = commandList.registrations.find((registration) => registration.id === id);
    return record?.getValue() ?? null;
  });

  const inlineCompletion = createInlineCompletionState({
    enabled: () => Boolean(onComplete),
    open: () => open,
    composing: () => composing,
    caretAtFieldEnd: () => caretAtFieldEnd,
    rightToLeft: () => isRightToLeftElement(anchorElement),
    query: () => query,
    caretIndex: () => caretIndex,
    activeItemId: () => (open ? commandList.activeItemId : null),
    activeValue: () => activeValue,
  });

  const ghostRect = $derived.by(() => {
    void selectionGeneration;
    if (!fieldAnchor || !inlineCompletion.visible) return null;
    return getCaretRect(fieldAnchor, fieldAnchor.value.length);
  });

  const ghostStyle = $derived.by(() => {
    if (!fieldAnchor) return '';
    const rect = ghostRect;
    // No `height` here: the rect's height is a line-height estimate from
    // getCaretRect, not a hard glyph box — clamping to it would clip a
    // descender in the rendered text.
    const position = rect
      ? `position: fixed; left: ${rect.left}px; top: ${rect.top}px;`
      : 'position: fixed;';
    return `${position} ${computeGhostOverlayFontStyle(fieldAnchor)}`;
  });

  const ghostPortalAttachment = createPortalAttachment({
    target: () => document.body,
    inheritAttributes: true,
    source: () => anchorElement,
  });

  $effect(() => {
    mounted = true;
  });

  $effect(() => {
    commandList.syncListboxId(listboxId);
  });

  /** The text the Escape latch compares: a text field's value. A caret source has none. */
  function readLatchValue(): string | undefined {
    return fieldAnchor ? fieldAnchor.value : caretSource ? '' : undefined;
  }

  $effect(() => {
    const currentAnchor = anchorElement;
    const currentValue = readLatchValue();
    // A caret source's rectangle is not reactive; every caret move bumps this generation.
    if (caretSource) void selectionGeneration;
    const currentRectKey = readCaretRectKey();
    if (
      dismissedTrigger &&
      (dismissedTrigger.anchor !== currentAnchor ||
        dismissedTrigger.value !== currentValue ||
        dismissedTrigger.caretIndex !== caretIndex ||
        dismissedTrigger.rectKey !== currentRectKey)
    ) {
      dismissedTrigger = null;
    }
    if (
      open &&
      dismissedTrigger &&
      dismissedTrigger.anchor === currentAnchor &&
      dismissedTrigger.value === currentValue &&
      dismissedTrigger.caretIndex === caretIndex &&
      dismissedTrigger.rectKey === currentRectKey
    ) {
      // Untracked, so what a caller reads in `onOpenChange` never re-runs this effect.
      untrack(() => setOpen(false));
    }
  });

  $effect(() => {
    const currentAnchor = anchorElement;
    if (!currentAnchor) return;

    function clearDismissalWhenSelectionMoves() {
      if (
        dismissedTrigger?.anchor === currentAnchor &&
        (dismissedTrigger.value !== readLatchValue() ||
          dismissedTrigger.rectKey !== readCaretRectKey() ||
          (fieldAnchor &&
            (dismissedTrigger.selectionStart !== fieldAnchor.selectionStart ||
              dismissedTrigger.selectionEnd !== fieldAnchor.selectionEnd)))
      ) {
        dismissedTrigger = null;
      }
      selectionGeneration += 1;
    }

    const stopSelectionchange = on(
      currentAnchor,
      'selectionchange',
      clearDismissalWhenSelectionMoves,
    );
    const stopSelect = on(currentAnchor, 'select', clearDismissalWhenSelectionMoves);
    const stopInput = on(currentAnchor, 'input', clearDismissalWhenSelectionMoves);
    const stopClick = on(currentAnchor, 'click', clearDismissalWhenSelectionMoves);
    const stopKeyup = on(currentAnchor, 'keyup', clearDismissalWhenSelectionMoves);
    // A `contenteditable` reports caret movement on the document, not on the element, and only
    // while the menu is open does the rectangle need to follow it.
    const stopDocumentSelectionchange =
      usesCaretSource && open
        ? on(document, 'selectionchange', clearDismissalWhenSelectionMoves)
        : undefined;

    return () => {
      stopSelectionchange();
      stopSelect();
      stopInput();
      stopClick();
      stopKeyup();
      stopDocumentSelectionchange?.();
    };
  });

  // The ghost overlay is positioned via a one-shot rect read (no
  // floating-ui autoUpdate loop), so scroll/resize need their own nudge to
  // stay live. Anchor-local scroll (a tall textarea's own scrollbar) and
  // page/ancestor scroll are different events; both can move the caret's
  // viewport position. Gated on `inlineCompletion.visible` — this is the
  // only time repositioning matters, so a closed menu or a host that never
  // enables ghost text never pays for these listeners.
  //
  // The window `scroll` listener is capture-phase and unthrottled, so it
  // fires for scroll anywhere in the document while ghost text is visible.
  // Coalesce with `requestAnimationFrame`: collapse any number of scroll
  // events within one frame into a single `selectionGeneration` bump, which
  // is the only thing that triggers the expensive `getCaretRect` mirror-div
  // read/write cycle downstream.
  $effect(() => {
    if (!fieldAnchor || !inlineCompletion.visible) return;
    const currentAnchor = fieldAnchor;

    let pendingFrame: number | null = null;
    const bumpSelectionGeneration = () => {
      if (pendingFrame !== null) return;
      pendingFrame = requestAnimationFrame(() => {
        pendingFrame = null;
        selectionGeneration += 1;
      });
    };
    const stopAnchorScroll = on(currentAnchor, 'scroll', bumpSelectionGeneration);
    const stopWindowScroll = on(window, 'scroll', bumpSelectionGeneration, { capture: true });
    const stopWindowResize = on(window, 'resize', bumpSelectionGeneration);

    return () => {
      stopAnchorScroll();
      stopWindowScroll();
      stopWindowResize();
      if (pendingFrame !== null) {
        cancelAnimationFrame(pendingFrame);
        pendingFrame = null;
      }
    };
  });

  $effect(() => {
    if (!open) {
      commandList.resetActiveItem();
      return;
    }
  });

  $effect(() => {
    void query;
    commandList.refreshRegistrationsReady();
  });

  $effect(() => {
    onStateChange?.({
      listboxId: commandList.listboxId,
      activeItemId: open ? commandList.activeItemId : null,
    });
  });

  $effect(() => {
    commandList.scrollActiveItemIntoView();
  });

  // While the menu is open the host is the combobox that controls its listbox, so give it
  // those semantics (COR-1999) and take them back on close or unmount. They also let axe
  // treat the listbox as a combobox popup, which is exempt from `scrollable-region-focusable`;
  // a bare textbox with a scrolling popup it never focuses is not. `aria-autocomplete="both"`,
  // which a host passes when ghost-text completion is on, is kept.
  $effect(() => {
    const host = anchorElement;
    if (!open || !host) return;
    return applyHostAttributes(host, {
      role: 'combobox',
      'aria-expanded': 'true',
      'aria-controls': commandList.listboxId,
      'aria-autocomplete': host.getAttribute('aria-autocomplete') === 'both' ? 'both' : 'list',
      // A combobox does not support `aria-multiline`: a multi-line textbox host (a `contenteditable`
      // editor) gives it up while the menu is open, and gets it back on close.
      'aria-multiline': null,
    });
  });

  $effect(() => {
    const host = anchorElement;
    if (!open || !host) return;
    return applyHostAttributes(host, { 'aria-activedescendant': commandList.activeItemId });
  });

  function activateItemById(id: string) {
    const record = commandList.activateItemById(id);
    if (!record) return;
    // The command list activates the item callback first; the menu-level
    // `onSelect` prop then receives the committed value and query.
    onSelect?.({ value: record.getValue(), query });
  }

  setCommandListContext(commandList.createContext(activateItemById));

  function dismiss({ latch = false }: { latch?: boolean } = {}) {
    if (!open) return;
    if (latch && anchorElement) {
      dismissedTrigger = {
        anchor: anchorElement,
        value: readLatchValue() ?? '',
        caretIndex,
        selectionStart: fieldAnchor?.selectionStart ?? null,
        selectionEnd: fieldAnchor?.selectionEnd ?? null,
        rectKey: readCaretRectKey(),
      };
    }
    setOpen(false);
    onDismiss?.();
  }

  function isModifiedKey(event: KeyboardEvent): boolean {
    return event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
  }

  // Escape ownership (CIN-427).
  //
  // Two-stage: first Escape dismisses inline ghost text without closing the
  // menu; only a second Escape (ghost already hidden) falls through to
  // dismiss the menu itself. This is the single place that logic lives —
  // both the anchor's own keydown listener below AND the escape-stack
  // registration further down call this same function, so there is exactly
  // one implementation of the two-stage semantics regardless of where focus
  // sits when Escape is pressed.
  function handleEscape(event?: KeyboardEvent): void {
    if (!open) return;
    if (event && (event.isComposing || event.keyCode === 229)) return;

    if (inlineCompletion.dismissGhostText()) {
      event?.preventDefault();
      event?.stopPropagation();
      return;
    }

    dismiss({ latch: true });
    event?.preventDefault();
    event?.stopPropagation();
  }

  // The stack handler is the top-most Escape consumer for the entire open
  // session, including with focus OUTSIDE the anchor — unlike the old
  // anchor-scoped-only keydown listener below, `pushEscapeHandler` receives
  // every window keydown regardless of focus location. That is a deliberate
  // behavior change: Escape now dismisses the menu even when focus has moved
  // elsewhere on the page while it's open.
  //
  // Depend on `hasAnchor` (a boolean), not `anchor` itself: a host that
  // replaces one non-null anchor with another (e.g. swapping which
  // textarea/input owns the menu) while `open` stays true must NOT tear down
  // and re-push this registration — doing so would move it above any
  // overlay that opened in the meantime, so a later Escape would dismiss
  // this (visually lower) menu first instead of that newer, higher overlay.
  // Only an actual null<->non-null transition should change registration —
  // matching the menu's own render condition, which cares about presence,
  // not identity.
  const hasAnchor = $derived(anchor != null);
  $effect(() => {
    // Matches the menu's own render condition (`mounted && open && anchor`,
    // line ~487): when a host clears or unmounts `anchor` while `open` stays
    // true, nothing renders, so this stack entry must not either — otherwise
    // it silently swallows Escape for a menu that's no longer visible,
    // blocking whatever overlay is actually on screen beneath it.
    if (!open || !hasAnchor) return;
    const releaseEscape = pushEscapeHandler(handleEscape);
    return releaseEscape;
  });

  function handleKeydown(event: KeyboardEvent) {
    if (!open) return;

    const isComposingEvent = event.isComposing || event.keyCode === 229;

    // Escape: fallback path. In a real browser the capture-phase
    // escape-stack listener (installed by the $effect above) runs first,
    // already ran the two-stage `handleEscape` logic, and called
    // preventDefault()/stopPropagation() — so `event.defaultPrevented` is
    // true here and this bails without re-running the logic. This branch
    // only does real work when the stack listener never ran (SSR/no-window
    // environments where `pushEscapeHandler` installed nothing).
    if (!isComposingEvent && event.key === 'Escape') {
      if (event.defaultPrevented) return;
      handleEscape(event);
      return;
    }

    // ArrowRight at the field end and unmodified Tab accept the ghost
    // text. Enter is deliberately left untouched below — it always
    // activates the listbox selection regardless of ghost-text state.
    if (
      !isComposingEvent &&
      inlineCompletion.visible &&
      !isModifiedKey(event) &&
      (event.key === 'ArrowRight' || event.key === 'Tab')
    ) {
      const completion = inlineCompletion.acceptCompletion();
      if (completion) {
        // stopPropagation, not just preventDefault: preventDefault only
        // suppresses the native action (focus traversal for Tab). Left to
        // bubble, an ancestor keydown listener (a FocusTrap, another
        // overlay) could still act on the same Tab press and move focus
        // anyway, breaking "Tab accepts and keeps focus on the anchor."
        event.preventDefault();
        event.stopPropagation();
        onComplete?.(completion);
        return;
      }
    }

    // A caret source has no ghost text, so Tab completes with the active option, as Enter does.
    // Without an active option, or modified, Tab is left to the host and to focus traversal.
    if (
      usesCaretSource &&
      !isComposingEvent &&
      event.key === 'Tab' &&
      !isModifiedKey(event) &&
      commandList.activeItemId !== null
    ) {
      event.preventDefault();
      event.stopPropagation();
      activateItemById(commandList.activeItemId);
      return;
    }

    commandList.handleKeydown({
      event,
      onEnter: activateItemById,
      ignoreModifiedNavigation: true,
    });
  }

  function handleDocumentPointerdown(event: PointerEvent) {
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (anchorElement?.contains(target)) return;
    if (listElement?.contains(target)) return;
    dismiss();
  }

  $effect(() => {
    const host = anchorElement;
    if (!open || !host) return;
    const stopKeydown = on(host, 'keydown', handleKeydown);
    const stopCompositionStart = on(host, 'compositionstart', () => {
      composing = true;
    });
    const stopCompositionEnd = on(host, 'compositionend', () => {
      composing = false;
    });
    const stopPointerdown = on(document, 'pointerdown', handleDocumentPointerdown, {
      capture: true,
    });

    return () => {
      stopKeydown();
      stopCompositionStart();
      stopCompositionEnd();
      stopPointerdown();
      // A `compositionstart` with no matching `compositionend` (menu closed
      // by an outside pointerdown, host-controlled dismiss, etc. while an
      // IME composition is in flight) would otherwise latch `composing` true
      // forever — the only thing that ever clears it is a `compositionend`
      // event on listeners this cleanup just removed. Reset here so every
      // fresh open starts from a clean, non-composing state.
      composing = false;
    };
  });
</script>

{#if mounted && open && fieldAnchor && inlineCompletion.visible}
  <span
    {@attach ghostPortalAttachment}
    aria-hidden="true"
    class="cinder-_floating-surface cinder-command-menu__ghost"
    data-cinder-position-ready={ghostRect !== null}
    style={ghostStyle}>{inlineCompletion.remainder}</span
  >
{/if}

{#if mounted && open && anchor}
  <div
    bind:this={listElement}
    {@attach portalAttachment}
    aria-hidden={anchoredOverlay.positionReady ? undefined : 'true'}
    class={classNames('cinder-_floating-surface', 'cinder-command-menu', className)}
    data-cinder-position-ready={anchoredOverlay.positionReady}
    style={anchoredOverlay.positionStyle}
  >
    <ul
      id={commandList.listboxId}
      role="listbox"
      aria-label={label}
      aria-describedby={showEmptyState ? emptyStateId : undefined}
      class="cinder-command-menu__listbox"
      data-cinder-empty={showEmptyState || undefined}
    >
      {@render items({ query })}
    </ul>
    {#if showEmptyState && empty}
      <div id={emptyStateId} class="cinder-command-menu__empty" role="status">
        {@render empty()}
      </div>
    {/if}
  </div>
{/if}
