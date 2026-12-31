<script lang="ts" module>
  export type { ModalProps } from './modal.types.ts';
</script>

<script lang="ts">
  import type { ModalProps } from './modal.types.ts';
  import { DEV } from 'esm-env';
  import { onDestroy } from 'svelte';
  import {
    coverBelowKeyboard,
    trackKeyboardInset,
  } from '@lostgradient/foundation/_internal/keyboard-inset.ts';
  import { reducedMotionFadeIn } from '@lostgradient/foundation/_internal/reduced-motion-fade.ts';
  import {
    DIALOG_SHEET_BREAKPOINT,
    readViewportBreakpoint,
    useViewportBelow,
  } from '@lostgradient/foundation/_internal/viewport-below.svelte.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import {
    overflowFade,
    overflowFadeEdges,
  } from '@lostgradient/foundation/utilities/attachments.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { useReducedMotion } from '@lostgradient/foundation/utilities/use-reduced-motion.svelte.ts';
  import { createFocusTrap } from '@lostgradient/focus-trap/components/focus-trap/index.ts';
  import Tooltip from '@lostgradient/tooltip/components/tooltip/tooltip.svelte';
  import {
    createSlidingDialogState,
    focusDialogBodyUnlessAutofocused,
  } from '@lostgradient/foundation/components/_internal/create-sliding-dialog-state.svelte.ts';
  import '@lostgradient/foundation/components/_scroll-fade.css';
  import './modal.css';

  /**
   * `typeof value === 'string'` first, THEN `.trim()` — a bare truthiness
   * check alone would let a non-string truthy value (e.g. an object slipping
   * through from dynamic/CMS-driven config that bypasses TypeScript) reach
   * `.trim()`, which does not exist on it, throwing inside the nameless-guard
   * $effect below and turning a dev-only warning into a hard crash. Accepts
   * `unknown` rather than `string | undefined` specifically because the
   * runtime value this guards against is exactly the case TypeScript's own
   * `string | undefined` type would already rule out.
   */
  function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.trim() !== '';
  }

  /**
   * Whether the body, or the form that ends it, ends in a row of two or more plain buttons: the
   * dialog's actions, written where the footer's alignment and phone layout do not reach them. One
   * button is content (a "Try again"), and a row with a role, or of toggles, is a control.
   */
  function endsInActions(body: HTMLElement): boolean {
    const last = body.lastElementChild;
    const row = last instanceof HTMLFormElement ? last.lastElementChild : last;
    if (row === null || row.hasAttribute('role')) return false;
    const actions = [...row.children].filter(
      (child) => !child.hasAttribute('data-cinder-button-status'),
    );
    return (
      actions.length > 1 &&
      actions.every((child) => child.matches('button:not([role], [aria-pressed])'))
    );
  }

  const titleId = $props.id();
  const descriptionId = `${titleId}-description`;

  let {
    open = $bindable(false),
    title,
    description,
    chrome = 'default',
    'aria-label': ariaLabel,
    role = 'dialog',
    dismissOnBackdropClick = true,
    dismissOnEscape = true,
    closeButtonVisible = true,
    sheetBelow = DIALOG_SHEET_BREAKPOINT,
    divided = true,
    class: className,
    children,
    footer,
    headerTrailing,
    triggerRef = null,
    describedById,
    onOpenChange,
    onDismiss,
    onExitComplete,
  }: ModalProps = $props();

  // The dialog state asks for a close more than once per close, so only a real change is reported.
  function setOpen(nextOpen: boolean): void {
    if (open === nextOpen) return;
    open = nextOpen;
    onOpenChange?.(nextOpen);
  }

  const isChromeless = $derived(chrome === 'none');

  let dialogElement: HTMLDialogElement | undefined = $state();
  let panelElement: HTMLDivElement | undefined = $state();
  let bodyElement: HTMLDivElement | undefined = $state();
  // The close button, which the "Close (Esc)" Tooltip anchors to by reference, so the tooltip's
  // panel is not rendered inside the corner button's own markup.
  let closeButtonElement: HTMLButtonElement | null = $state(null);
  // `mounted` is false during SSR and becomes true after the first client-side
  // effect. The dialog renders ONLY once mounted — never merely because
  // `open` is true — per OVERLAY-POLICY.md's SSR rule (hard constraint): the
  // overlay surface must render nothing on the server regardless of its
  // initial `open` state, matching Drawer's `{#if dialogState.hydrated}` and
  // Popover's `{#if mounted && ...}` gates. This keeps the <dialog> entirely
  // absent from SSR HTML whether the modal starts open or closed. The
  // trade-off (documented in the policy) is a one-frame render delay on the
  // client when an overlay starts open, in exchange for a single, predictable
  // hydration model with no `open={true}` server/client mismatch. An earlier
  // revision of this file briefly emitted the `open` HTML attribute directly
  // during SSR to avoid that one-frame delay for a deep-linked initially-open
  // modal — reverted (PR #1422 review): a plain attribute-open `<dialog>` is
  // not a real top-layer modal (no `::backdrop`, no focus trap, no scroll
  // lock, no inertness of the rest of the page), which is worse than the
  // policy's accepted one-frame delay, and it broke the single predictable
  // hydration model the policy exists to guarantee.
  let mounted = $state(false);

  const reducedMotion = useReducedMotion();

  // Below `sheetBelow` (760px of viewport unless told otherwise) the modal is a bottom sheet
  // (row 05d), the one phone presentation every dialog shares, ConfirmDialog and a form modal
  // alike (COR-2448 AC5). `false` keeps a centred card. A chromeless modal owns the whole
  // surface, so never docks.
  const sheetBreakpoint = $derived(readViewportBreakpoint(sheetBelow, 'Modal', 'sheetBelow'));
  const narrowViewport = useViewportBelow(() => sheetBreakpoint);
  const sheet = $derived(narrowViewport.current && !isChromeless);
  // The grabber invites a person to dismiss the sheet by hand, so it is drawn only when the sheet
  // can be dismissed that way. An alertdialog refuses a backdrop press, and a handle on it would
  // promise a gesture that does nothing.
  const showGrabber = $derived(sheet && dismissOnBackdropClick !== false);

  // The body joins the tab order only while it scrolls, so text-only modal content remains
  // reachable by keyboard after a person tabs past the close control.
  const bodyOverflowFade = overflowFade({ keyboardScrollable: true, markScrollable: true });
  // With no rule under the header, the body fades at its start as well once scrolled from it. A
  // chromeless modal has no header to fade under.
  const startFaded = $derived(!divided && !isChromeless);
  // The attachment adds the recipe's class, so a divided modal's markup stays as it was.
  const measureStartFade = overflowFadeEdges('block');
  function bodyStartFade(body: HTMLElement): () => void {
    body.classList.add('cinder-_scroll-fade-start');
    const stop = measureStartFade(body);
    return () => {
      stop?.();
      body.classList.remove('cinder-_scroll-fade-start');
    };
  }
  // Owns focus capture/restore, body scroll lock, escape-stack participation
  // (a no-op handler — Modal handles Escape via the native <dialog> `cancel`
  // event, but still needs a stack entry so non-dialog overlays above it
  // route their own Escape correctly per OVERLAY-POLICY), and — the piece
  // Modal previously lacked entirely — a real exit-transition grace period.
  // This is the same shared mechanism Drawer already uses, so all
  // three dialog-based overlays animate symmetrically in and out.
  const dialogState = createSlidingDialogState({
    getOpen: () => open,
    setOpen,
    getDialogElement: () => dialogElement,
    getPanelElement: () => panelElement,
    getReducedMotion: () => reducedMotion.current,
    // A sheet slides in with motion, so with less motion it cross-fades instead of vanishing.
    getFadeOnReducedMotion: () => sheet,
    getTriggerRef: () => triggerRef,
    // Initial focus strategy: if a child carries `autofocus`, the native
    // dialog already focused it; otherwise focus the body container
    // (tabindex=-1) so initial focus lands on meaningful content rather than
    // the close-X button. The shared helper defers via tick() — onOpen fires
    // in the same effect that first sets renderPanel, before the panel
    // subtree (and the bodyElement binding) has flushed.
    onOpen: ({ focusWasVisible }) =>
      focusDialogBodyUnlessAutofocused({
        focusWasVisible,
        getOpen: () => open,
        getDialogElement: () => dialogElement,
        getBodyElement: () => bodyElement,
      }),
    // Fires once the exit transition genuinely finishes and the panel
    // actually unmounts (not merely when `open` flips false) — see
    // `onExitComplete` on ModalProps. `SlidingDialogState` already skips
    // this callback on a reopen-during-close (the panel never actually
    // unmounts in that case), so no extra guard is needed here.
    onClosed: () => onExitComplete?.(),
  });

  $effect(() => {
    mounted = true;
  });

  // The sheet rides above the on-screen keyboard and scrolls inside itself (row 05j).
  $effect(() => {
    if (!open || !sheet) return;
    return trackKeyboardInset();
  });

  $effect(() => {
    if (!open || !sheet || !panelElement) return;
    return coverBelowKeyboard(panelElement);
  });

  $effect(() => {
    if (
      role === 'alertdialog' &&
      (dismissOnBackdropClick !== false ||
        dismissOnEscape !== false ||
        closeButtonVisible !== false)
    ) {
      devWarn(
        '[cinder/Modal] role="alertdialog" requires dismissOnBackdropClick={false}, dismissOnEscape={false}, and closeButtonVisible={false}. ' +
          'Without these, Escape or backdrop click can bypass the mandatory acknowledgement. ' +
          'Use <AlertDialog> instead, or pass all three companion props explicitly.',
      );
    }
  });

  // Runtime nameless guard: the discriminated `chrome` union enforces this at
  // the type level, but a consumer building props dynamically (spread props,
  // a CMS-driven config, etc.) can still bypass TypeScript and render a
  // nameless dialog. Warn in both directions rather than assuming the type
  // system caught it.
  //
  // `isNonEmptyString` guards with `typeof value === 'string'` BEFORE
  // calling `.trim()` — a non-string truthy value (e.g. a stray object from
  // dynamic config bypassing TS) has no `.trim()` method and would otherwise
  // throw inside this $effect, turning a dev-only warning into a hard crash.
  // Any non-string value is treated as not a valid name.
  $effect(() => {
    if (!isChromeless && !isNonEmptyString(title)) {
      devWarn(
        '[cinder/Modal] rendered with chrome="default" but no non-empty `title`. ' +
          'The visible heading also supplies the accessible name — without it the dialog has no name for assistive technology.',
      );
    }
    if (isChromeless && !isNonEmptyString(ariaLabel)) {
      devWarn(
        '[cinder/Modal] rendered with chrome="none" but no non-empty `aria-label`. ' +
          "The chromeless chrome renders no header, so `aria-label` is the only source of the dialog's accessible name — without it the dialog has no name for assistive technology.",
      );
    }
  });

  // Catches a dialog's actions written in the body instead of `footer`, where they are left-aligned
  // and scroll away. It reads the body once per open, in development only. Review by 2027-06-30:
  // remove it if it has caught nothing by then.
  // A derived boolean, so a prop that changes while the modal is open does not repeat the warning.
  const actionsBelongInFooter = $derived(DEV && open && !isChromeless && footer === undefined);
  $effect(() => {
    if (!actionsBelongInFooter || !bodyElement) return;
    if (endsInActions(bodyElement)) {
      devWarn(
        '[cinder/Modal] the body ends in a row of buttons. Pass the actions in the `footer` snippet, which aligns them, ' +
          'keeps them in view while the body scrolls and lays them out on a phone. ' +
          "A submit button there takes `form` with the form's id. For a sentence and two buttons, use <ConfirmDialog>.",
      );
    }
  });

  $effect(() => {
    dialogState.syncOpenState();
  });

  // Single source of truth for all user-initiated dismissal paths: Escape, backdrop click,
  // and the close-X button. `open` flips FIRST (inside requestClose) so a thrown callback
  // does not leave the dialog's reactive state open. Callbacks are not awaited; sync throws
  // propagate to the caller.
  function dismiss() {
    dialogState.requestClose();
    onDismiss?.();
  }

  onDestroy(() => {
    dialogState.destroy();
    // Defensive: a native <dialog> shown via showModal() is promoted to the
    // browser's top layer, outside ordinary document flow. When a consumer
    // composes Modal behind its own conditional mount (e.g. clearing a
    // mount flag from `onExitComplete`, the same pattern Popover/
    // SelectionPopover support), the surrounding block's teardown can leave
    // this element attached even after this component instance is
    // destroyed — the top-layer promotion means it is not a normal
    // document-flow child removal. Explicitly detach it so no closed
    // <dialog> is ever left behind in the DOM.
    dialogElement?.remove();
  });

  function handleBackdropClick(event: MouseEvent) {
    if (!dialogState.consumeMatchingPress(event) || !dismissOnBackdropClick) return;
    if (event.target === dialogElement) {
      dismiss();
      return;
    }
    if (!isChromeless) return;
    // Chromeless mode (chrome="none") fills the dialog's entire content box
    // with the panel/body — `dialogElement` itself has no visible padding
    // or gap left to click, so `event.target === dialogElement` can never
    // be true there. The panel and body ARE the backdrop-equivalent
    // surface for this chrome: a click that lands directly on either
    // (rather than on real content the consumer rendered inside them)
    // dismisses, the same way a default-chrome backdrop click does.
    if (event.target === panelElement || event.target === bodyElement) {
      dismiss();
      return;
    }
    // The canonical chromeless composition is a consumer-rendered root
    // child that fills the body (width/height 100%) — the panel/body check
    // above never fires there, since every empty-surface click's target is
    // that child, not the body. `data-cinder-modal-backdrop` is a
    // consumer-supplied marker (same idiom as OVERLAY-POLICY.md's
    // `data-cinder-initial-focus`): place it on your own full-bleed scrim
    // wrapper and a click landing DIRECTLY on that element (not on a
    // deeper descendant — real content still doesn't dismiss) is treated as
    // a backdrop click. This works regardless of how deeply the consumer's
    // content is nested, independent of the panel/body checks above.
    const targetElement = event.target;
    if (
      targetElement instanceof Element &&
      targetElement.hasAttribute('data-cinder-modal-backdrop')
    ) {
      dismiss();
    }
  }

  function handleNativeCancel(event: Event) {
    // Escape key fires the native 'cancel' event on <dialog>. We prevent the default
    // so the browser doesn't close the dialog through its own mechanism — we route
    // exclusively through dismiss() → requestClose() → the exit transition → the real
    // 'close' event → dialogState.handleClose(). This ensures exactly one close path
    // for Escape.
    event.preventDefault();
    if (!dismissOnEscape) return;
    dismiss();
  }

  // The browser closes a dialog on a repeated Escape whatever `cancel` does. Cancelling the key
  // here, after everything inside has had it, asks the browser to close nothing. Cancelling also
  // takes what the browser would do with the key, so it is left alone where that is something
  // else: closing a menu, a second dialog or a select's list, or clearing a search input.
  /**
   * Set once a search input kept its words after the key was left to it, as in WebKit, and never
   * unset: the browser counts the keys left to it, and in time closes the dialog.
   */
  let searchesKeepWords = false;
  /** The search input the last Escape was left to, until the browser's answer is read. */
  let offeredSearch: HTMLInputElement | null = null;

  /**
   * Called for any event after the key that isn't the browser's report of emptying the input.
   * Chromium and Firefox report it before any other, so without it the browser cleared nothing,
   * whatever the input holds now: the page may have emptied it. A timer would not do, since
   * Chromium runs one after keys typed in the next 30ms.
   */
  function readSearchAnswer(): void {
    if (offeredSearch) searchesKeepWords = true;
    offeredSearch = null;
  }

  function handleInput() {
    if (offeredSearch?.value === '') offeredSearch = null;
    else readSearchAnswer();
  }

  function browserUsesEscape(target: EventTarget | null): boolean {
    const layers = dialogElement?.querySelectorAll(
      'dialog[open], [popover]:not([popover="manual"])',
    );
    if ([...(layers ?? [])].some((layer) => layer.matches('dialog, :popover-open'))) return true;
    if (!(target instanceof Element)) return false;
    if (target instanceof HTMLInputElement) {
      if (searchesKeepWords || target.type !== 'search' || target.value === '') return false;
      if (target.readOnly) return false;
      offeredSearch = target;
      return true;
    }
    const select = target.closest('select');
    // An open customizable select's list sends its keys here. `:open` alone doesn't say a browser
    // has one (Firefox draws its own list), and a browser without `:open` can't be asked.
    return select !== null && CSS.supports('selector(:open)') && select.matches(':open');
  }

  function handleKeydown(event: KeyboardEvent) {
    // A held key repeats with no release between.
    readSearchAnswer();
    if (dismissOnEscape || event.key !== 'Escape' || event.isComposing) return;
    // A key something inside has canceled asks the browser for nothing.
    if (event.defaultPrevented) return;
    if (!browserUsesEscape(event.target)) event.preventDefault();
  }
</script>

{#if mounted}
  <!--
    `aria-describedby` below is gated on `isNonEmptyString(describedById)`,
    not a bare truthiness check (PR #1422 review): a plain empty string is
    already falsy and excluded either way, but a WHITESPACE-ONLY
    `describedById` (e.g. "   ") is truthy in JS — a bare `describedById ?
    ... : {}` would emit `aria-describedby="   "`, referencing an id that
    cannot exist, even though the `described-by-non-empty` constraint
    (`nonEmpty`, which also trims) already rejects that same value, and
    the generated schema now carries a matching `minLength`/`pattern:
    '\S'` restriction on this prop. Reusing the same guard the
    title/aria-label nameless-effect below already relies on keeps
    runtime, constraints, and schema in agreement.
  -->
  <dialog
    bind:this={dialogElement}
    class={classNames('cinder-modal', className)}
    {role}
    aria-modal="true"
    data-cinder-chrome={isChromeless ? 'none' : undefined}
    data-cinder-sheet={sheet ? 'docked' : undefined}
    data-cinder-grabber={sheet && !showGrabber ? 'none' : undefined}
    {...isChromeless ? { 'aria-label': ariaLabel } : { 'aria-labelledby': titleId }}
    {...isNonEmptyString(describedById)
      ? { 'aria-describedby': describedById }
      : !isChromeless && isNonEmptyString(description)
        ? { 'aria-describedby': descriptionId }
        : {}}
    data-cinder-closing={dialogState.isClosing ? '' : undefined}
    onclose={() => dialogState.handleClose()}
    {@attach (element) => dialogState.trackBackdropPress(element)}
    onclick={handleBackdropClick}
    oncancel={handleNativeCancel}
    onkeydown={handleKeydown}
    onkeyup={readSearchAnswer}
    oninput={handleInput}
  >
    {#if dialogState.renderPanel}
      <!--
        The native <dialog> opened with showModal() already traps focus in
        supporting browsers. The shared focus-trap is a defence-in-depth fallback
        that keeps Tab / Shift+Tab cycling inside the panel; it carefully filters
        hidden/inert/disabled/`tabindex="-1"` elements. Modal owns its own initial
        focus (the body container, below) and focus restoration (via
        `dialogState`'s `getTriggerRef`), so the trap runs with
        `manageInitialFocus: false` and `restoreFocus: false` — without the
        former the trap would yank focus off the body onto the close button on
        the next microtask. `active` also drops during the closing transition
        so the trap stops enforcing tab-containment while the panel fades out.
      -->
      <div
        bind:this={panelElement}
        class="cinder-modal__panel"
        data-cinder-divided={divided ? undefined : 'false'}
        data-cinder-chrome={isChromeless ? 'none' : undefined}
        data-cinder-closing={dialogState.isClosing ? '' : undefined}
        inert={dialogState.isClosing}
        {@attach reducedMotionFadeIn(() => reducedMotion.current && sheet)}
        {@attach createFocusTrap({
          active: () => open && !dialogState.isClosing,
          restoreFocus: false,
          manageInitialFocus: false,
          // A control that replaces itself (a "Refresh" button that starts a reload) drops focus
          // to <body>; the body container is where initial focus lands, so recovery lands there.
          recoveryFocus: () => bodyElement,
        })}
      >
        {#if showGrabber}<div class="cinder-modal__grabber" aria-hidden="true"></div>{/if}
        {#if !isChromeless}
          <div
            class="cinder-modal__header"
            data-cinder-closable={closeButtonVisible ? '' : undefined}
            data-cinder-trailing={headerTrailing ? '' : undefined}
          >
            {#if isNonEmptyString(description)}
              <div class="cinder-modal__heading">
                <h2 id={titleId} class="cinder-modal__title">{title}</h2>
                <p id={descriptionId} class="cinder-modal__description">{description}</p>
              </div>
            {:else}
              <h2 id={titleId} class="cinder-modal__title">{title}</h2>
            {/if}
            {#if headerTrailing}
              <div class="cinder-modal__header-trailing">{@render headerTrailing()}</div>
            {/if}
          </div>
        {/if}

        <div
          bind:this={bodyElement}
          class="cinder-modal__body cinder-_scroll-fade"
          data-cinder-chrome={isChromeless ? 'none' : undefined}
          tabindex="-1"
          {@attach bodyOverflowFade}
          {@attach startFaded ? bodyStartFade : undefined}
        >
          {@render children()}
        </div>

        {#if footer}
          <div class="cinder-modal__footer" data-cinder-chrome={isChromeless ? 'none' : undefined}>
            {@render footer()}
          </div>
        {/if}

        <!--
          Rendered last so tabbing forward from the panel leaves it last in
          sequential focus order. CSS positions it visually in the corner. The
          Tooltip sits before the button so the button stays the last focusable
          element: the tooltip's own panel is not focusable, and it renders in
          the dialog's top layer while it shows.
        -->
        {#if closeButtonVisible}
          <Tooltip
            text="Close (Esc)"
            placement="bottom"
            describe={false}
            triggerRef={closeButtonElement}
          />
          <button
            bind:this={closeButtonElement}
            type="button"
            class="cinder-modal__close"
            data-cinder-chrome={isChromeless ? 'none' : undefined}
            aria-label="Close"
            onclick={dismiss}
          >
            <svg
              class="cinder-modal__close-icon"
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 20 20"
              fill="currentColor"
              aria-hidden="true"
            >
              <path
                d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z"
              />
            </svg>
          </button>
        {/if}
      </div>
    {/if}
  </dialog>
{/if}
