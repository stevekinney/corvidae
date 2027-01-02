<script lang="ts" module>
  import type { Snippet } from 'svelte';
  import type { SortableItemContext } from '@lostgradient/foundation/utilities/sortable-controller.types.ts';
  import type { SortableReorderMode } from './sortable-list/sortable-list.types.ts';

  /** Internal props for SortableItem — not part of the public package API. */
  export type SortableItemProps<Item> = {
    /**
     * The item being rendered. Accepted for generic type symmetry with the parent's
     * snippet, but not read directly — the component uses itemKey and itemLabel instead.
     */
    item: Item;
    itemKey: string | number;
    index: number;
    itemLabel: string;
    formatHandleLabel: (itemLabel: string) => string;
    /** How the row is reordered. Lists that never move a row by button leave it as `handle`. */
    reorderMode?: SortableReorderMode;
    /** Where the handle goes: after the content, or wherever the content renders it. */
    handlePlacement?: 'end' | 'content';
    /** Allow pointer dragging from the non-interactive row body. */
    dragFromBody?: boolean;
    formatMoveUpLabel?: (itemLabel: string) => string;
    formatMoveDownLabel?: (itemLabel: string) => string;
    children: Snippet<[SortableItemContext]>;
    handle?: Snippet<[{ pressed: boolean; label: string }]>;
    instructionsId: string;
    total: number;
    class?: string;
  };
</script>

<script lang="ts" generics="Item">
  import { tick } from 'svelte';
  import { getSortableContext } from '@lostgradient/foundation/utilities/sortable-controller.svelte.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import { ArrowDown, ArrowUp } from '@lostgradient/foundation/components/icons/index.ts';

  let {
    item: _item,
    itemKey,
    index,
    itemLabel,
    formatHandleLabel,
    reorderMode = 'handle',
    handlePlacement = 'end',
    dragFromBody = false,
    formatMoveUpLabel = (label) => `Move ${label} up`,
    formatMoveDownLabel = (label) => `Move ${label} down`,
    children,
    handle,
    instructionsId,
    total,
    class: className,
  }: SortableItemProps<Item> = $props();

  const context = getSortableContext();

  // Stable internal row id for pointer midpoint calculations.
  const rowId = $props.id();

  let handleEl = $state<HTMLButtonElement | null>(null);
  let rowEl = $state<HTMLLIElement | null>(null);

  // Pointer session state — plain let (not $state) since these values do not
  // drive template rendering or $derived expressions; they are bookkeeping only.
  let pointerActive = false;
  let pointerId: number | null = null;
  // Two separate rAF handles so move-recompute and auto-scroll don't compete.
  let moveRafHandle: number | null = null;
  let scrollRafHandle: number | null = null;
  let latestPointerY = 0;
  let latestPointerX = 0;
  let listEl: HTMLElement | null = null;
  let windowPointerListenersActive = false;

  // Reactive state for the pointer-drag preview portal.
  // previewX / previewY drive data-preview-x / data-preview-y on the row element
  // and the --placeholder / --lifted class toggle — they must be $state.
  // isDraggingWithPointer gates both the class toggle and the data-attribute output.
  let previewX = $state(0);
  let previewY = $state(0);
  let isDraggingWithPointer = $state(false);

  // Portal dimensions are captured at lift time and written imperatively to the
  // portal's CSS custom properties inside createPreviewPortal. They never drive
  // reactive rendering, so plain let is correct here.
  let previewWidth = 0;
  let previewHeight = 0;

  // The portal element appended to document.body during a pointer drag.
  let previewPortalEl: HTMLElement | null = null;

  const isLifted = $derived(
    context.controller.phase === 'lifted' && context.controller.liftedKey === itemKey,
  );

  const isDropTarget = $derived(
    context.controller.phase === 'lifted' && context.controller.liftedTo === index,
  );

  const showHandle = $derived(reorderMode !== 'buttons');
  // A single row has nowhere to move and no other rows to line its buttons up with, so it has none.
  const showMoveButtons = $derived(
    reorderMode !== 'handle' && context.step !== undefined && total > 1,
  );

  // A move re-renders the row at its new place, and the button that was pressed may no longer
  // exist there (the second row moved up is the first, which has no Move up). Remember which
  // direction was pressed and put focus back on that button or, failing that, the other one.
  let pendingMoveFocus: 'up' | 'down' | null = null;

  async function requestMove(delta: -1 | 1): Promise<void> {
    pendingMoveFocus = delta === -1 ? 'up' : 'down';
    context.step?.(itemKey, delta, itemLabel);
    await tick();
    restoreMoveFocus();
  }

  function restoreMoveFocus(): void {
    if (pendingMoveFocus === null || !rowEl) return;
    const preferred = pendingMoveFocus;
    pendingMoveFocus = null;
    // A row may hold a list of its own, whose rows have move buttons too: only this row's count.
    const own = [...rowEl.querySelectorAll<HTMLElement>('[data-cinder-move]')].filter(
      (button) =>
        button.closest('[data-sortable-row]') === rowEl && !(button as HTMLButtonElement).disabled,
    );
    const target = own.find((button) => button.dataset['cinderMove'] === preferred) ?? own[0];
    target?.focus();
  }

  // The consumer's `onReorder` may apply the new order after the call returns, so a move that
  // changes this row's place also restores focus once the row has been placed.
  $effect(() => {
    void index;
    if (pendingMoveFocus !== null) void tick().then(restoreMoveFocus);
  });

  // A keyboard move re-renders the keyed rows, and moving the lifted row's node in the document can
  // drop focus from its handle: the person is then mid-move with no visible focus ring. Put focus
  // back on the handle once the new order has rendered.
  async function keepHandleFocused(): Promise<void> {
    await tick();
    if (handleEl && handleEl.isConnected && document.activeElement !== handleEl) {
      handleEl.focus({ preventScroll: true });
    }
  }

  const itemContext: SortableItemContext = {
    get isLifted() {
      return isLifted;
    },
    get isDropTarget() {
      return isDropTarget;
    },
    get visualIndex() {
      return index;
    },
    get total() {
      return total;
    },
    get moveButtons() {
      return showMoveButtons ? moveButtons : undefined;
    },
    get handleButton() {
      return showHandle && handlePlacement === 'content' ? handleButton : undefined;
    },
  };

  const handleLabel = $derived(formatHandleLabel(itemLabel));

  // Grab offset: distance from the pointer to the row's top-left corner at lift
  // time. Stored so subsequent moves keep the preview under the original grab
  // point rather than jumping to the row's center.
  let grabOffsetX = 0;
  let grabOffsetY = 0;

  // Create a fixed-position portal overlay that follows the pointer.
  // The overlay clones the visual appearance of the lifted row so the user
  // can see what they are dragging regardless of where the placeholder sits.
  function createPreviewPortal(pointerX: number, pointerY: number): void {
    if (typeof document === 'undefined') return;
    if (previewPortalEl) return;
    if (!rowEl) return;

    const rect = rowEl.getBoundingClientRect();
    previewWidth = rect.width;
    previewHeight = rect.height;

    // Capture the pointer's offset from the row's top-left at lift time so the
    // preview stays anchored under the grab point (not the row's center).
    grabOffsetX = pointerX - rect.left;
    grabOffsetY = pointerY - rect.top;

    const portal = document.createElement('div');
    portal.setAttribute('data-cinder-drag-preview', '');
    portal.setAttribute('aria-hidden', 'true');
    portal.setAttribute('inert', '');
    portal.className = 'cinder-sortable-drag-preview';
    if (rowEl.parentElement?.hasAttribute('data-cinder-sortable-list')) {
      portal.setAttribute('data-cinder-sortable-list-preview', '');
    }

    // Clone the row's inner HTML into the preview so the user sees the
    // card content at the pointer location.
    const clone = rowEl.cloneNode(true) as HTMLElement;
    // Remove pointer/keyboard event attributes from the clone so the preview
    // is entirely inert. The clone is aria-hidden / inert at the portal level.
    clone.removeAttribute('data-sortable-row');
    clone.removeAttribute('data-key');
    clone.removeAttribute('data-key-type');
    clone.removeAttribute('data-row-id');
    // Strip all id attributes from the clone and its descendants to prevent
    // duplicate id values in the document, which would break getElementById,
    // label/for associations, and aria relationships during a drag.
    clone.removeAttribute('id');
    clone.querySelectorAll('[id]').forEach((descendant) => {
      descendant.removeAttribute('id');
    });
    portal.appendChild(clone);

    // Position the portal so its top-left aligns with the row's bounding rect
    // at the moment of lift — the transform will then track the pointer delta.
    portal.style.setProperty('--preview-width', `${previewWidth}px`);
    portal.style.setProperty('--preview-height', `${previewHeight}px`);
    portal.style.setProperty('--preview-left', `${rect.left}px`);
    portal.style.setProperty('--preview-top', `${rect.top}px`);
    portal.style.setProperty('--preview-dx', '0px');
    portal.style.setProperty('--preview-dy', '0px');

    document.body.appendChild(portal);
    previewPortalEl = portal;
    isDraggingWithPointer = true;
  }

  // Update the portal's translate offset so it follows the pointer.
  function updatePreviewPosition(pointerX: number, pointerY: number): void {
    if (!previewPortalEl || !rowEl) return;
    if (typeof document === 'undefined') return;

    const rect = rowEl.getBoundingClientRect();
    // Compute the top-left position that keeps the grab point under the pointer.
    // The portal's origin (--preview-left / --preview-top) is the row's bounding
    // rect; --preview-dx / --preview-dy shift it so the grab point aligns with
    // the current pointer. Equivalent to: newLeft = pointerX - grabOffsetX.
    const dx = pointerX - grabOffsetX - rect.left;
    const dy = pointerY - grabOffsetY - rect.top;

    previewPortalEl.style.setProperty('--preview-left', `${rect.left}px`);
    previewPortalEl.style.setProperty('--preview-top', `${rect.top}px`);
    previewPortalEl.style.setProperty('--preview-dx', `${dx}px`);
    previewPortalEl.style.setProperty('--preview-dy', `${dy}px`);

    // Keep reactive state in sync so tests can read it from data-attributes or
    // computed style rather than CSS custom properties.
    previewX = pointerX;
    previewY = pointerY;
  }

  function destroyPreviewPortal(): void {
    // Cancel any queued move-rAF before removing the portal so a pending frame
    // cannot write to a stale or removed portal element, or interfere with a
    // subsequent drag session that starts before the frame fires.
    if (moveRafHandle !== null) {
      cancelAnimationFrame(moveRafHandle);
      moveRafHandle = null;
    }
    if (previewPortalEl) {
      previewPortalEl.remove();
      previewPortalEl = null;
    }
    isDraggingWithPointer = false;
  }

  function addWindowPointerListeners(): void {
    if (windowPointerListenersActive || typeof window === 'undefined') return;
    // Keyed DOM moves can revoke capture; track the session independently of its handle.
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handleWindowPointerUp);
    window.addEventListener('pointercancel', handleWindowPointerCancel);
    windowPointerListenersActive = true;
  }

  function removeWindowPointerListeners(): void {
    if (!windowPointerListenersActive || typeof window === 'undefined') return;
    window.removeEventListener('pointermove', handlePointerMove);
    window.removeEventListener('pointerup', handleWindowPointerUp);
    window.removeEventListener('pointercancel', handleWindowPointerCancel);
    windowPointerListenersActive = false;
  }

  function endPointerSession(reason: 'drop' | 'cancel'): void {
    if (reason === 'drop') {
      if (moveRafHandle !== null) {
        cancelAnimationFrame(moveRafHandle);
        moveRafHandle = null;
      }
      recomputeTarget();
      updatePreviewPosition(latestPointerX, latestPointerY);
    } else {
      if (moveRafHandle !== null) {
        cancelAnimationFrame(moveRafHandle);
        moveRafHandle = null;
      }
    }
    if (scrollRafHandle !== null) {
      cancelAnimationFrame(scrollRafHandle);
      scrollRafHandle = null;
    }

    if (pointerId !== null && handleEl?.hasPointerCapture(pointerId)) {
      try {
        handleEl.releasePointerCapture(pointerId);
      } catch {
        // Browser may have already revoked capture (common on pointercancel).
      }
    }

    destroyPreviewPortal();
    removeWindowPointerListeners();

    pointerActive = false;
    pointerId = null;
    listEl = null;

    if (reason === 'drop') {
      context.commitDrop(itemKey, itemLabel);
    } else {
      context.cancel(itemLabel);
    }
  }

  function scheduleAutoScroll(): void {
    if (!pointerActive) return;

    const SCROLL_ZONE = 32;
    const SCROLL_SPEED = 8;
    const viewportHeight = window.innerHeight;

    scrollRafHandle = requestAnimationFrame(() => {
      scrollRafHandle = null;
      if (!pointerActive) return;

      if (latestPointerY < SCROLL_ZONE) {
        window.scrollBy(0, -SCROLL_SPEED);
        // getBoundingClientRect forces a layout flush after scrollBy — intentional,
        // so midpoints reflect the post-scroll positions.
        recomputeTarget();
        scheduleAutoScroll();
      } else if (latestPointerY > viewportHeight - SCROLL_ZONE) {
        window.scrollBy(0, SCROLL_SPEED);
        recomputeTarget();
        scheduleAutoScroll();
      }
    });
  }

  function recomputeTarget(): void {
    if (!pointerActive) return;

    if (context.getPointerTarget) {
      const target = context.getPointerTarget({
        activeKey: itemKey,
        pointerX: latestPointerX,
        pointerY: latestPointerY,
        itemLabel,
      });
      if (target) context.move(target.index, itemLabel, target.total);
      return;
    }

    if (!listEl) return;

    // Direct children only, filtered by attribute rather than a `:scope > selector`
    // querySelectorAll call. Both approaches are equivalent in every real browser —
    // this is a happy-dom testability fix, not a behavior change. happy-dom's
    // querySelectorAll does not implement the `:scope` combinator (verified:
    // `ul.querySelectorAll(':scope > [data-sortable-row]')` returns 0 matches where
    // `ul.querySelectorAll('[data-sortable-row]')` returns the expected count; real
    // Chromium returns the same count for both). No prior test in this file caught
    // this — they stubbed pointer capture but never getBoundingClientRect, and
    // asserted only on the preview portal / class state, never on resulting order,
    // so they could not have exercised — or caught a failure in — this targeting
    // path either way. `.children` filtered by attribute produces the same
    // direct-children result in both real browsers and happy-dom, so it is the
    // version to keep testable.
    const rows = Array.from(listEl.children).filter(
      (el): el is HTMLElement => el instanceof HTMLElement && el.hasAttribute('data-sortable-row'),
    );
    // Live measurement is intentional, not a bug: each recompute reads the CURRENT
    // (possibly already-reordered-by-the-previous-move) layout of every non-lifted
    // row. That is correct — the placeholder physically occupies the gap at the
    // current drop target, so measuring live rects against the live pointer
    // position is what lets a single drag session walk through every position in
    // the list, one rAF-throttled frame at a time. Snapshotting rects once at lift
    // time would go stale the moment the first move reflows the list.
    // data-row-id → dataset.rowId via DOM camelCase conversion
    const nonLifted = rows.filter((r) => r.dataset['rowId'] !== String(rowId));
    const midpoints = nonLifted.map((r) => {
      const rect = r.getBoundingClientRect();
      return rect.top + rect.height / 2;
    });
    const insertionIndex = midpoints.filter((m) => m < latestPointerY).length;

    const target = Math.max(0, Math.min(insertionIndex, total - 1));
    context.move(target, itemLabel, total);
  }

  function handlePointerDown(event: PointerEvent): void {
    // Ignore re-entry while already tracking a drag (e.g., second touch point).
    if (pointerActive) return;
    // Only primary button (left click / touch).
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    if (!handleEl) return;

    // Find the list element for later DOM queries.
    listEl = handleEl.closest('.cinder-sortable-list') as HTMLElement | null;

    event.preventDefault();
    pointerActive = true;
    pointerId = event.pointerId;
    latestPointerX = event.clientX;
    latestPointerY = event.clientY;

    handleEl.setPointerCapture(event.pointerId);
    context.lift(itemKey, index, itemLabel, total);

    // Guard portal creation on a successful lift. The controller rejects concurrent
    // lifts (returns void but leaves phase === 'lifted' with a *different* key if
    // another item is already active). Only proceed when this item is now the
    // lifted key — otherwise release capture and bail without creating the portal.
    if (context.controller.phase !== 'lifted' || context.controller.liftedKey !== itemKey) {
      try {
        handleEl.releasePointerCapture(event.pointerId);
      } catch {
        // Already revoked by the browser.
      }
      pointerActive = false;
      pointerId = null;
      listEl = null;
      return;
    }

    // Create the drag preview after lift so the row is in lifted state
    // when we clone it, then position relative to the pointer.
    createPreviewPortal(event.clientX, event.clientY);
    updatePreviewPosition(event.clientX, event.clientY);
    addWindowPointerListeners();
    scheduleAutoScroll();
  }

  function handleRowPointerDown(event: PointerEvent): void {
    if (!dragFromBody || !(event.target instanceof Element)) return;
    if (event.target.closest('[data-sortable-row]') !== rowEl) return;
    if (
      event.target.closest(
        'button, a, input, select, textarea, [contenteditable], [role="button"], [role="link"]',
      )
    )
      return;
    handlePointerDown(event);
  }

  function handlePointerMove(event: PointerEvent): void {
    if (!pointerActive || event.pointerId !== pointerId) return;
    latestPointerX = event.clientX;
    latestPointerY = event.clientY;
    // Gate DOM reads to one per animation frame to avoid layout thrash on every event.
    // Uses a separate handle from scrollRafHandle so auto-scroll and move don't compete.
    if (moveRafHandle === null) {
      moveRafHandle = requestAnimationFrame(() => {
        moveRafHandle = null;
        recomputeTarget();
        updatePreviewPosition(latestPointerX, latestPointerY);
      });
    }
    // Restart auto-scroll loop if it has stopped (e.g. pointer entered edge zone
    // after starting from the middle of the page).
    if (scrollRafHandle === null) {
      scheduleAutoScroll();
    }
  }

  function handleWindowPointerUp(event: PointerEvent): void {
    if (!pointerActive || (pointerId !== null && event.pointerId !== pointerId)) return;
    endPointerSession('drop');
  }

  function handleWindowPointerCancel(event: PointerEvent): void {
    if (!pointerActive || (pointerId !== null && event.pointerId !== pointerId)) return;
    endPointerSession('cancel');
  }

  function handleKeyDown(event: KeyboardEvent): void {
    const { key } = event;

    if (!isLifted) {
      if (key === ' ' || key === 'Enter') {
        event.preventDefault();
        context.lift(itemKey, index, itemLabel, total);
      }
      return;
    }

    switch (key) {
      case 'ArrowLeft':
      case 'ArrowRight':
        if (
          context.handleLiftedKeydown?.({
            event,
            itemKey,
            itemLabel,
            index,
            total,
          }) === true
        ) {
          return;
        }
        break;

      case ' ':
      case 'Enter':
        event.preventDefault();
        if (pointerActive) {
          endPointerSession('drop');
        } else {
          context.commitDrop(itemKey, itemLabel);
        }
        break;

      case 'ArrowDown':
        event.preventDefault();
        context.move(context.controller.liftedTo + 1, itemLabel, total);
        void keepHandleFocused();
        break;

      case 'ArrowUp':
        event.preventDefault();
        context.move(context.controller.liftedTo - 1, itemLabel, total);
        void keepHandleFocused();
        break;

      case 'Home':
        event.preventDefault();
        context.move(0, itemLabel, total);
        void keepHandleFocused();
        break;

      case 'End':
        event.preventDefault();
        context.move(total - 1, itemLabel, total);
        void keepHandleFocused();
        break;

      case 'Escape':
        event.preventDefault();
        if (pointerActive) {
          endPointerSession('cancel');
        } else {
          context.cancel(itemLabel);
        }
        break;

      case 'Tab':
        // Cancel but allow native focus movement.
        if (pointerActive) {
          endPointerSession('cancel');
        } else {
          context.cancel(itemLabel);
        }
        break;
    }
  }

  // Observe controller state: if the controller transitions to idle while a pointer
  // session is active on this item (e.g., window Escape handler cancels from outside),
  // clean up local pointer bookkeeping without calling context.cancel() again.
  //
  // Read phase first so this effect always tracks controller.phase as a reactive
  // dependency — pointerActive is a plain `let` and does not create a dependency.
  $effect(() => {
    const phase = context.controller.phase;
    if (!pointerActive || phase !== 'idle') return;
    // Controller was cancelled externally. Release capture and stop rAFs.
    if (moveRafHandle !== null) {
      cancelAnimationFrame(moveRafHandle);
      moveRafHandle = null;
    }
    if (scrollRafHandle !== null) {
      cancelAnimationFrame(scrollRafHandle);
      scrollRafHandle = null;
    }
    if (pointerId !== null && handleEl?.hasPointerCapture(pointerId)) {
      try {
        handleEl.releasePointerCapture(pointerId);
      } catch {}
    }
    destroyPreviewPortal();
    removeWindowPointerListeners();
    pointerActive = false;
    pointerId = null;
    listEl = null;
  });

  // Cleanup on component destroy (e.g., parent removes item mid-lift).
  $effect(() => {
    return () => {
      if (!pointerActive) return;

      if (context.controller.phase === 'lifted' && context.controller.liftedKey === itemKey) {
        // Full cancel — stops rAFs, releases capture, announces cancelled.
        endPointerSession('cancel');
      } else {
        // Controller already auto-cancelled; only do local cleanup.
        if (moveRafHandle !== null) {
          cancelAnimationFrame(moveRafHandle);
          moveRafHandle = null;
        }
        if (scrollRafHandle !== null) {
          cancelAnimationFrame(scrollRafHandle);
          scrollRafHandle = null;
        }
        if (pointerId !== null && handleEl?.hasPointerCapture(pointerId)) {
          try {
            handleEl.releasePointerCapture(pointerId);
          } catch {
            // Already revoked.
          }
        }
        destroyPreviewPortal();
        removeWindowPointerListeners();
        pointerActive = false;
        pointerId = null;
        listEl = null;
      }
    };
  });
</script>

{#snippet moveButtons()}
  <span class="cinder-sortable-move-buttons">
    <!-- Both buttons always render, so Up and Down keep one place in every row; the one with
         nowhere to go is disabled rather than removed. -->
    <Button
      iconOnly
      size="sm"
      variant="secondary"
      aria-label={formatMoveUpLabel(itemLabel)}
      data-cinder-move="up"
      disabled={index === 0}
      onclick={() => requestMove(-1)}
    >
      <ArrowUp aria-hidden="true" />
    </Button>
    <Button
      iconOnly
      size="sm"
      variant="secondary"
      aria-label={formatMoveDownLabel(itemLabel)}
      data-cinder-move="down"
      disabled={index >= total - 1}
      onclick={() => requestMove(1)}
    >
      <ArrowDown aria-hidden="true" />
    </Button>
  </span>
{/snippet}

{#snippet handleButton()}
  <button
    bind:this={handleEl}
    type="button"
    class="cinder-sortable-handle"
    aria-label={handleLabel}
    aria-pressed={isLifted}
    aria-describedby={instructionsId}
    onkeydown={handleKeyDown}
    onpointerdown={handlePointerDown}
  >
    {#if handle}
      {@render handle({ pressed: isLifted, label: handleLabel })}
    {:else}
      <!-- Default drag handle icon (six-dot grip: a drag handle, never mistaken for a menu) -->
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="currentColor"
        aria-hidden="true"
        focusable="false"
      >
        <circle cx="5.5" cy="3.5" r="1.25" /><circle cx="10.5" cy="3.5" r="1.25" /><circle
          cx="5.5"
          cy="8"
          r="1.25"
        /><circle cx="10.5" cy="8" r="1.25" /><circle cx="5.5" cy="12.5" r="1.25" /><circle
          cx="10.5"
          cy="12.5"
          r="1.25"
        />
      </svg>
    {/if}
  </button>
{/snippet}

<li
  bind:this={rowEl}
  onpointerdown={handleRowPointerDown}
  data-sortable-row
  data-key={itemKey}
  data-key-type={typeof itemKey}
  data-row-id={rowId}
  data-preview-x={isDraggingWithPointer ? previewX : undefined}
  data-preview-y={isDraggingWithPointer ? previewY : undefined}
  aria-roledescription="sortable item"
  class={classNames(
    'cinder-sortable-item',
    isLifted && isDraggingWithPointer && 'cinder-sortable-item--placeholder',
    isLifted && !isDraggingWithPointer && 'cinder-sortable-item--lifted',
    !isLifted && context.controller.phase === 'lifted' && 'cinder-sortable-item--shifting',
    className,
  )}
>
  {@render children(itemContext)}

  {#if showHandle && handlePlacement === 'end'}
    {@render handleButton()}
  {/if}
</li>
