<script lang="ts" module>
  export type { CommandPaletteProps } from './command-palette.types.ts';
</script>

<script lang="ts">
  import type { CommandPaletteProps } from './command-palette.types.ts';
  import X from '@lucide/svelte/icons/x';
  import { onDestroy, tick } from 'svelte';

  import { trackKeyboardInset } from '@lostgradient/foundation/_internal/keyboard-inset.ts';
  import { reducedMotionFadeIn } from '@lostgradient/foundation/_internal/reduced-motion-fade.ts';
  import {
    PHONE_VIEWPORT_BREAKPOINT,
    readViewportBreakpoint,
    useViewportBelow,
  } from '@lostgradient/foundation/_internal/viewport-below.svelte.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { useReducedMotion } from '@lostgradient/foundation/utilities/use-reduced-motion.svelte.ts';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import Kbd from '@lostgradient/kbd/components/kbd/kbd.svelte';
  import Spinner from '@lostgradient/spinner/components/spinner/spinner.svelte';
  import { statusGlyph } from '@lostgradient/foundation/utilities/status-glyph.ts';
  import { setCommandListContext } from '@lostgradient/foundation/components/_internal/command-list-context.ts';
  import { createCommandListState } from '@lostgradient/foundation/components/_internal/create-command-list-state.svelte.ts';
  import { createSlidingDialogState } from '@lostgradient/foundation/components/_internal/create-sliding-dialog-state.svelte.ts';
  import '@lostgradient/command-menu/components/command-item/command-item.css';
  import './command-palette.css';

  let {
    open = $bindable(false),
    placeholder = 'Search…',
    label = 'Command palette',
    query = $bindable(''),
    onOpenChange,
    onExitComplete,
    triggerRef = null,
    items,
    empty,
    footer,
    status,
    listLabel,
    onShiftEnter,
    sheetBelow = PHONE_VIEWPORT_BREAKPOINT,
    closeLabel = 'Close',
    closeButtonVisible = false,
    escapeHint = 'esc',
    class: className,
  }: CommandPaletteProps = $props();

  // The dialog state asks for a close more than once per close, so only a real change is reported.
  function setOpen(nextOpen: boolean): void {
    if (open === nextOpen) return;
    open = nextOpen;
    onOpenChange?.(nextOpen);
  }

  // ── IDs ──────────────────────────────────────────────────────────────────
  const baseId = $props.id();
  const listboxId = `${baseId}-listbox`;
  const inputId = `${baseId}-input`;

  // ── DOM refs ─────────────────────────────────────────────────────────────
  let dialogElement: HTMLDialogElement | undefined = $state();
  let panelElement: HTMLDivElement | undefined = $state();
  let listboxElement: HTMLUListElement | undefined = $state();
  let inputElement: HTMLInputElement | undefined = $state();

  const reducedMotion = useReducedMotion();

  // Below `sheetBelow` the palette is a bottom sheet (rows 05d, 06c). It reads the viewport through
  // the shared hook, like Popover, so server markup is always the centred panel.
  const sheetBreakpoint = $derived(
    readViewportBreakpoint(sheetBelow, 'CommandPalette', 'sheetBelow'),
  );
  const narrowViewport = useViewportBelow(() => sheetBreakpoint);
  const sheet = $derived(narrowViewport.current);

  const commandList = createCommandListState(listboxId);

  $effect(() => {
    // Track query so this re-runs on every query change.
    void query;
    // A new query is a new list: drop a row the arrows or the pointer chose, so the highlight
    // follows the first enabled option, including one that mounts later.
    commandList.resetActiveItem();
    commandList.refreshRegistrationsReady();
  });

  // ── Sliding-dialog lifecycle ────────────────────────────────────────────
  // Adopts SlidingDialogState (the same mechanism Modal and Drawer use)
  // rather than hand-rolling an exit lifecycle. Per OVERLAY-POLICY.md,
  // "Transition lifecycle" > "The contract": the component renders
  // data-cinder-closing on its animated panel for the full duration of the
  // exit transition, and the shared waitForTransitionCompletion helper (used
  // internally by SlidingDialogState) — not a fixed timeout — decides when
  // the panel actually unmounts and the native dialog closes. This also
  // gives the palette the counted lockBodyScroll() acquisition/release and
  // the hydrated-gated SSR pattern it previously lacked (both tracked as
  // OVERLAY-POLICY.md deviations under CIN-426, alongside this lifecycle
  // gap itself).
  const dialogState = createSlidingDialogState({
    getOpen: () => open,
    setOpen,
    getDialogElement: () => dialogElement,
    getPanelElement: () => panelElement,
    getReducedMotion: () => reducedMotion.current,
    // A sheet slides in with motion, so with less motion it cross-fades instead of vanishing.
    getFadeOnReducedMotion: () => sheet,
    getTriggerRef: () => triggerRef,
    onOpen: () => {
      query = '';
      commandList.resetActiveItem();
      // Deferred: the panel subtree (and the inputElement binding) has not
      // flushed yet in the same effect that first sets renderPanel — mirrors
      // focusDialogBodyUnlessAutofocused's own tick() deferral for
      // Modal/Drawer in create-sliding-dialog-state.svelte.ts.
      void tick().then(() => {
        if (open) inputElement?.focus();
        return undefined;
      });
    },
    onClosed: () => onExitComplete?.(),
  });

  $effect(() => {
    dialogState.markHydrated();
  });

  // The sheet rides above the on-screen keyboard and scrolls inside itself (row 05j).
  $effect(() => {
    if (!open || !sheet) return;
    return trackKeyboardInset();
  });

  $effect(() => {
    dialogState.syncOpenState();
  });

  onDestroy(() => {
    dialogState.destroy();
  });

  // ── Dialog event handlers ─────────────────────────────────────────────────

  // Matches modal.svelte's oncancel wiring: the native <dialog> fires
  // `cancel` before `close` when Escape is pressed. Prevent the browser's
  // own dialog-closing behavior so the sole close path is
  // dialogState.requestClose() → the exit transition → the real `close`
  // event → dialogState.handleClose().
  function handleCancel(event: Event) {
    dialogState.handleNativeCancel(event);
  }

  // The `close` event fires when the native dialog actually closes (any
  // path) — SlidingDialogState.handleClose() is the single place that
  // releases the scroll lock and escape-stack registration, restores focus,
  // and reports completion via onClosed.
  function handleClose() {
    dialogState.handleClose();
  }

  function handleBackdropClick(event: MouseEvent) {
    dialogState.handleBackdropClick(event);
  }

  // ── Keyboard routing ──────────────────────────────────────────────────────
  function isPlainShiftEnter(event: KeyboardEvent): boolean {
    if (event.key !== 'Enter' || !event.shiftKey) return false;
    if (event.altKey || event.ctrlKey || event.metaKey) return false;
    // Return that ends text composition is typing, as in the shared list's own handling.
    return !event.isComposing && event.keyCode !== 229;
  }

  function handleKeydown(event: KeyboardEvent) {
    if (onShiftEnter && isPlainShiftEnter(event)) {
      event.preventDefault();
      event.stopPropagation();
      onShiftEnter({ query });
      return;
    }
    const handled = commandList.handleKeydown({
      event,
      onEnter: (id) => commandList.activateItemById(id),
      preventDefaultOnEmptyEnter: true,
    });
    if (!handled || listboxElement === undefined) return;

    // Bring the group heading and end padding into view along with the boundary option.
    if (event.key === 'Home') listboxElement.scrollTop = 0;
    if (event.key === 'End') listboxElement.scrollTop = listboxElement.scrollHeight;
  }

  function clear(): void {
    query = '';
    inputElement?.focus();
  }

  function handleInput(event: Event) {
    const target = event.target as HTMLInputElement;
    query = target.value;
  }

  $effect(() => {
    commandList.scrollActiveItemIntoView();
  });

  // ── Context ───────────────────────────────────────────────────────────────
  setCommandListContext(commandList.createContext());

  const showEmpty = $derived(
    dialogState.hydrated &&
      commandList.registrationsReady &&
      commandList.registrations.length === 0,
  );

  // ── Status ────────────────────────────────────────────────────────────────
  const StatusGlyph = $derived(
    status === undefined || status.kind === 'info' ? undefined : statusGlyph(status.kind),
  );
  const closeTitle = $derived(escapeHint === false ? closeLabel : `${closeLabel} (${escapeHint})`);

  function handleStatusAction(): void {
    const onSelect = status?.action?.onSelect;
    // The action usually replaces the status that holds its button, which would drop focus.
    inputElement?.focus();
    onSelect?.();
  }
</script>

{#snippet statusText(title: string, description: string | undefined)}
  <span class="cinder-command-palette__status-title">{title}</span>
  {#if description}
    <span class="cinder-command-palette__status-description">{description}</span>
  {/if}
{/snippet}

{#if dialogState.hydrated}
  <dialog
    bind:this={dialogElement}
    class="cinder-command-palette"
    aria-label={label}
    aria-modal="true"
    oncancel={handleCancel}
    onclose={handleClose}
    {@attach (element) => dialogState.trackBackdropPress(element)}
    onclick={handleBackdropClick}
    data-cinder-sheet={sheet ? 'docked' : undefined}
    data-cinder-closing={dialogState.isClosing ? '' : undefined}
  >
    {#if dialogState.renderPanel}
      <div
        bind:this={panelElement}
        class={classNames('cinder-command-palette__panel', className)}
        data-cinder-closing={dialogState.isClosing ? '' : undefined}
        inert={dialogState.isClosing}
        {@attach reducedMotionFadeIn(() => reducedMotion.current && sheet)}
      >
        {#if sheet}
          <div class="cinder-command-palette__grabber" aria-hidden="true"></div>
        {/if}
        <label for={inputId} class="cinder-command-palette__label">{label}</label>
        <div class="cinder-command-palette__search">
          <svg
            class="cinder-command-palette__search-icon"
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 20 20"
            fill="currentColor"
            aria-hidden="true"
          >
            <path
              fill-rule="evenodd"
              d="M9 3.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM2 9a7 7 0 1112.452 4.391l3.328 3.329a.75.75 0 11-1.06 1.06l-3.329-3.328A7 7 0 012 9z"
              clip-rule="evenodd"
            />
          </svg>
          <input
            bind:this={inputElement}
            id={inputId}
            type="text"
            class="cinder-command-palette__input"
            role="combobox"
            autocomplete="off"
            autocorrect="off"
            spellcheck="false"
            {placeholder}
            value={query}
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={listboxId}
            aria-activedescendant={commandList.activeItemId ?? undefined}
            oninput={handleInput}
            onkeydown={handleKeydown}
          />
          {#if closeButtonVisible}
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              quiet
              class="cinder-command-palette__close"
              aria-label={closeLabel}
              title={closeTitle}
              onclick={() => dialogState.requestClose()}
            >
              {#snippet leadingIcon()}<X />{/snippet}
            </Button>
          {:else if sheet}
            <Button
              variant="ghost"
              size="sm"
              class="cinder-command-palette__close"
              label={closeLabel}
              onclick={() => dialogState.requestClose()}
            />
          {:else if escapeHint !== false}
            <span class="cinder-command-palette__escape" aria-hidden="true">
              <Kbd size="sm" label={escapeHint} />
            </span>
          {/if}
        </div>

        <ul
          bind:this={listboxElement}
          id={listboxId}
          role="listbox"
          aria-label={listLabel}
          class="cinder-command-palette__listbox"
        >
          {@render items({ query })}
        </ul>

        {#if showEmpty && empty && status === undefined}
          <div class="cinder-command-palette__empty" role="status">
            {@render empty({ clear })}
          </div>
        {/if}

        <!-- Both live regions stay in the page while the palette is open, because a region that
             arrives together with its words is often not announced. -->
        <div class="cinder-command-palette__status" data-cinder-status={status?.kind}>
          {#if status?.kind === 'loading'}
            <span class="cinder-command-palette__status-icon" aria-hidden="true">
              <Spinner size="sm" />
            </span>
          {:else if StatusGlyph}
            <span class="cinder-command-palette__status-icon" aria-hidden="true">
              <StatusGlyph />
            </span>
          {/if}
          <div class="cinder-command-palette__status-text" role="status">
            {#if status && status.kind !== 'error'}
              {@render statusText(status.title, status.description)}
            {/if}
          </div>
          <div class="cinder-command-palette__status-text" role="alert">
            {#if status?.kind === 'error'}
              {@render statusText(status.title, status.description)}
            {/if}
          </div>
          {#if status?.action}
            <Button
              variant="secondary"
              size="sm"
              class="cinder-command-palette__status-action"
              label={status.action.label}
              onclick={handleStatusAction}
            />
          {/if}
        </div>

        {#if footer}
          <div class="cinder-command-palette__footer">
            {@render footer()}
          </div>
        {/if}
      </div>
    {/if}
  </dialog>
{/if}
