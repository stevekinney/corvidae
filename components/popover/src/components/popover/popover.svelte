<script lang="ts" module>
  export type {
    PopoverFocusManagement,
    PopoverPlacement,
    PopoverProps,
    PopoverRole,
    PopoverTriggerAttributes,
    PopoverWidthMode,
  } from './popover.types.ts';
</script>

<script lang="ts">
  import type { PopoverProps } from './popover.types.ts';
  import { keepPressesFromLabel } from './label-presses.ts';
  import { onDestroy, tick, untrack } from 'svelte';
  import type { Attachment } from 'svelte/attachments';
  import type { Placement } from '@floating-ui/dom';
  import { createAnchoredOverlay } from '@lostgradient/foundation/_internal/anchored-overlay.svelte.ts';
  import { createAnchoredOverlayExitState } from '@lostgradient/foundation/_internal/anchored-overlay-exit.svelte.ts';
  import { captureFocus, pushEscapeHandler } from '@lostgradient/foundation/_internal/overlay.ts';
  import {
    PHONE_VIEWPORT_BREAKPOINT,
    readViewportBreakpoint,
    useViewportBelow,
  } from '@lostgradient/foundation/_internal/viewport-below.svelte.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { restoreFocusTo } from '@lostgradient/foundation/utilities/focus.ts';
  import {
    createClickOutside,
    overflowFade,
  } from '@lostgradient/foundation/utilities/attachments.ts';
  import { useReducedMotion } from '@lostgradient/foundation/utilities/use-reduced-motion.svelte.ts';
  import Drawer from '@lostgradient/drawer/components/drawer/drawer.svelte';
  import { createPortalAttachment } from '@lostgradient/portal/components/portal/index.ts';
  import { anchorIsInModalDialog } from '@lostgradient/portal/components/portal/portal.utilities-top-layer.svelte.ts';
  import {
    createInheritedPortalStyle,
    findNearestOpenTopLayer,
  } from '@lostgradient/portal/components/portal/portal.utilities.svelte.ts';
  import '@lostgradient/foundation/components/_floating-surface.css';
  import '@lostgradient/foundation/components/_scroll-fade.css';
  import './popover.css';

  let {
    id: panelIdProp,
    open = $bindable(false),
    placement = 'bottom-start',
    offset = 8,
    arrowVisible = false,
    label,
    ariaLabelledby,
    titleVisible = true,
    closeButtonVisible = true,
    triggerRef = null,
    trigger,
    children,
    role = 'dialog',
    focusManagement = 'panel',
    initialFocus,
    outsideClickIgnoreRefs = [],
    wireTriggerAria = true,
    closeOnEscape = true,
    widthMode = 'content',
    sheetBelow = PHONE_VIEWPORT_BREAKPOINT,
    portalScopeClass,
    class: className,
    onOpenChange,
    onExitComplete,
    lazy = false,
  }: PopoverProps = $props();

  function setOpen(nextOpen: boolean): void {
    if (open === nextOpen) return;
    open = nextOpen;
    onOpenChange?.(nextOpen);
  }

  // Pixels. With less room than this on either side, a panel that took the focus covers some of its
  // trigger. One that left the focus there never does: the person is still using the trigger.
  const SMALLEST_SCROLLING_PANEL = 192;

  const FOCUSABLE_SELECTOR =
    'details > summary:first-of-type, button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])';

  function findFirstFocusable(
    container: HTMLElement | undefined | null,
    passOver?: string,
  ): HTMLElement | null {
    if (!container) return null;
    const candidates = container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
    for (const el of candidates) {
      if (passOver && el.matches(passOver)) continue;
      if (el.closest('[hidden], [inert], [aria-hidden="true"]')) continue;
      return el;
    }
    return null;
  }

  const sheetBreakpoint = $derived(readViewportBreakpoint(sheetBelow, 'Popover', 'sheetBelow'));
  const narrowViewport = useViewportBelow(() => sheetBreakpoint);
  // Both are settled once for each opening, below.
  let inDrawer = $state(false);
  let mayDock = $state(false);
  // Docking only restyles the panel, so it follows the viewport while the panel is open, as
  // Dropdown and MultiSelect do (COR-3718). The Drawer draws the content in another element, and
  // going in or out of it would lose the focus, the text and the scrolling in there. So a popover
  // that opened in a Drawer stays in it, and one that did not docks its own panel.
  const sheetForm: 'anchored' | 'drawer' | 'docked' = $derived(
    inDrawer ? 'drawer' : mayDock && narrowViewport.current ? 'docked' : 'anchored',
  );
  const drawerTitle = $derived(label ?? 'Popover');

  // The Drawer owns initial focus in the sheet, and it honors an autofocused
  // child over its body, so the caller's `initialFocus` choice (a calendar's
  // selected day, say) is marked `autofocus` as the sheet content mounts. The
  // content remounts with each open, so the choice is made per session.
  const markInitialSheetFocus: Attachment<HTMLDivElement> = (content) => {
    const target = initialFocus?.(content);
    if (!target || !content.contains(target)) return;
    target.autofocus = true;
    return () => {
      target.autofocus = false;
    };
  };

  let triggerWrapper: HTMLSpanElement | undefined = $state();
  let portalScopeElement: HTMLDivElement | undefined = $state();
  let panelElement: HTMLDivElement | undefined = $state();
  let arrowElement: HTMLSpanElement | undefined = $state();

  const generatedPanelId = $props.id();
  const panelId = $derived(panelIdProp ?? generatedPanelId);

  // A popover with a button of its own serves its panel: it is in the server HTML as a native
  // popover the button opens with no script, and that element stays where it is for good
  // (COR-3698). Without the popover API the script draws it as it does a `lazy` one.
  let popoverSupported = $state(true);
  const served = $derived(Boolean(trigger) && !lazy && popoverSupported);
  // True until this script takes the served panel over: at once when it is closed, and when it
  // closes if a person opened it first. Until then the browser shows and dismisses it and the
  // stylesheet places it.
  let browserPlaced = $state(true);
  const stylesheetPlaced = $derived(served && browserPlaced);
  const anchorName = `--cinder-popover-${generatedPanelId}`;

  function resolveTriggerAnchor(): HTMLElement | null {
    return triggerRef && triggerRef.isConnected
      ? triggerRef
      : (findFirstFocusable(triggerWrapper) ?? null);
  }

  // `triggerRef.isConnected` is a native DOM read, not a reactive source. A
  // direct triggerRef that detaches/re-attaches while the popover remains open
  // still requires a fresh ref; an open transition re-resolves snippet triggers.
  const anchorElement = $derived.by((): HTMLElement | null => {
    // Re-resolve the snippet anchor on each open transition. A trigger can be
    // disabled while its owner initializes and become focusable before the
    // user opens the popover without replacing the wrapper element.
    //
    // Read through `open || exitState.renderPanel`, NOT the raw `open` prop:
    // reading `open` directly makes THIS derived (and therefore
    // `createAnchoredOverlay`'s `anchor()`, which depends on it via
    // `resolvedAnchorElement`) invalidate on every ordinary close the instant
    // `open` flips false — tearing down and rebriefly rebuilding position
    // tracking even though the resolved anchor element itself hasn't
    // actually changed. Gating on the render-panel-inclusive union instead
    // means this only recomputes when a session genuinely starts (open
    // transitions true) or fully ends (`renderPanel` clears once the exit
    // transition completes) — not on the ordinary-close tick in between,
    // which is exactly when `createAnchoredOverlay`'s effect must stay
    // stable for the retained panel's positioning to hold through the fade.
    void (open || exitState.renderPanel);
    return resolveTriggerAnchor();
  });
  const resolvedAriaLabel = $derived(
    ariaLabelledby ? undefined : role === 'dialog' ? (label ?? 'Popover') : label,
  );

  // Snapshot of the last non-null anchor. A controlled consumer can close by
  // removing or disabling the trigger in the same update that flips `open`
  // false (`anchorElement` re-resolves reactively above and goes null the
  // instant that happens) — without this, the template's mount gate below
  // would unmount the panel immediately, well before its exit transition
  // could play, and `anchoredOverlay` would reset `positionStyle` to ''
  // (anchored-overlay.svelte.ts resets position when its `anchor()` getter
  // returns null). `resolvedAnchorElement` falls back to this snapshot,
  // mirroring SelectionPopover's `lastVirtualAnchor`.
  //
  // Deliberately NOT gated on `exitState.isClosing`: `$effect`s (which is
  // where `exitState.sync()` runs) fire after a render has already
  // committed, so on the exact tick `open` and `anchorElement` both go
  // false/null together, `isClosing` would still read its PRE-close value
  // here and the fallback would never engage — the panel would unmount in
  // that same render, one tick before `exitState` ever gets a chance to
  // start closing. Falling back whenever `anchorElement` is null (open,
  // closing, or otherwise) is what actually closes that race.
  let lastAnchorElement = $state<HTMLElement | null>(null);
  $effect(() => {
    // Read `open` explicitly so this effect re-runs on every new open
    // session, not only when `anchorElement`'s VALUE actually changes.
    // `$derived` only notifies downstream consumers when its recomputed
    // value fails an equality check — reopening with the SAME still-
    // connected trigger recomputes `anchorElement` to the identical element,
    // so without this read the effect would never re-fire and
    // `lastAnchorElement` would stay at whatever `onClosed` cleared it to
    // (null) from the PREVIOUS session, until the trigger's identity
    // happened to change. That left a real gap: if that same trigger was
    // later removed mid-close on a SUBSEQUENT session, `resolvedAnchorElement`
    // would have no fallback to fall back to and the panel would unmount
    // without playing its exit.
    void open;
    if (anchorElement) {
      lastAnchorElement = anchorElement;
      return;
    }
    // The anchor went null. Retain the snapshot ONLY for an actual CLOSING
    // session — drop it in every other case:
    //
    // - `open` is currently true: the trigger disconnected while the
    //   Popover is ostensibly still open (no close was ever requested), not
    //   mid-exit. Retaining here would freeze `resolvedAnchorElement` on a
    //   disconnected element indefinitely — positioning would keep
    //   computing against a stale, no-longer-attached rect instead of
    //   reflecting that there's genuinely no anchor anymore. Drop it
    //   immediately.
    // - `open` is false AND `exitState.renderPanel` is already false: no
    //   session at all (the trigger disconnected while already fully
    //   closed) — nothing to retain for.
    //
    // Only `!open && exitState.renderPanel` (a close has been requested and
    // the exit transition is still in flight) keeps the snapshot alive.
    // `exitState.renderPanel` rather than `exitState.isClosing` for the same
    // effect-ordering reason as `resolvedAnchorElement`'s consumers below —
    // it reads the CURRENT (not one-tick-stale) retention need.
    if (open || !exitState.renderPanel) {
      lastAnchorElement = null;
    }
  });
  const resolvedAnchorElement = $derived(anchorElement ?? lastAnchorElement);

  // mounted gates the panel a popover does not serve, so SSR emits empty markup regardless of
  // open. See _internal/OVERLAY-POLICY.md ("SSR rule").
  let mounted = $state(false);
  let capturedFocus: HTMLElement | null = null;
  let resolvedAnchorAtOpen: HTMLElement | null = null;
  let pendingInitialFocus = $state(false);
  // Not `$state`: the open effect writes it and reads it back in its own teardown and in the
  // initial-focus effect, which `pendingInitialFocus` already re-runs. Under Svelte 5.61 the
  // teardown read the default `'panel'` instead of the `'preserve'` the effect had just written to
  // this `$state`, and pulled focus back to the anchor after a `'preserve'` session (the Combobox).
  let openSessionFocusManagement: 'panel' | 'preserve' = 'panel';

  let isDestroyed = false;
  onDestroy(() => {
    isDestroyed = true;
  });

  // Snapshot of the last resolved portal target (the nearest open top-layer
  // boundary, or `document.body`). Retaining the anchor (`resolvedAnchorElement`
  // above) is not enough on its own: when a controlled Popover inside a modal
  // or another top-layer owner closes while its trigger is removed,
  // `findNearestOpenTopLayer` can no longer walk up from a disconnected (or
  // now-absent) anchor to find that boundary — without this snapshot the
  // portal scope would fall through to `document.body`, and the enclosing
  // top-layer surface would then paint above the still-exiting Popover.
  let lastResolvedPortalTarget = $state<HTMLElement | null>(null);
  $effect(() => {
    // Same re-arming reason as `lastAnchorElement`'s effect above: read
    // `open` explicitly so a reopen with the SAME anchor (whose value
    // wouldn't otherwise change and so wouldn't re-notify this effect)
    // still refreshes the snapshot instead of leaving it at whatever a
    // PRIOR `onClosed` cleared it to.
    void open;
    if (!anchorElement) {
      // Same guard as `lastAnchorElement` above: retain ONLY for an actual
      // closing session (`!open && exitState.renderPanel`) — if `open` is
      // still true, the trigger vanished outside any close request, so drop
      // the snapshot immediately rather than freezing the portal target on
      // a boundary resolved from a now-disconnected anchor.
      if (open || !exitState.renderPanel) lastResolvedPortalTarget = null;
      return;
    }
    try {
      lastResolvedPortalTarget = findNearestOpenTopLayer(anchorElement) ?? document.body;
    } catch {
      lastResolvedPortalTarget = document.body;
    }
  });

  const portalScopeAttachment = createPortalAttachment({
    target: () => {
      if (!anchorElement) return lastResolvedPortalTarget ?? document.body;
      try {
        return findNearestOpenTopLayer(anchorElement) ?? document.body;
      } catch {
        return document.body;
      }
    },
    inheritAttributes: true,
    source: () => resolvedAnchorElement,
  });
  const inheritedPortalStyle = createInheritedPortalStyle(
    // `resolvedAnchorElement`, not the live `anchorElement`: when a
    // controlled Popover inside a locally themed subtree closes while
    // removing its trigger, the live anchor goes null even though the
    // active condition below stays true through the exit — sourcing from
    // the live anchor would recompute the inherited style as empty and the
    // retained panel would lose its tokens/typography/direction/color-scheme
    // mid-fade. `resolvedAnchorElement` falls back to the same
    // `lastAnchorElement` snapshot the anchor/positioning already use.
    () => resolvedAnchorElement,
    // Gated on `exitState.renderPanel`, not `exitState.isClosing`, for the
    // same effect-ordering reason as the positioning gate below: `open`
    // becomes `false` one tick before `exitState.sync()`'s effect can set
    // `isClosing`, so gating on `isClosing` here would briefly clear the
    // inherited custom properties/typography/direction/color-scheme while
    // the panel remains visible. Keeping this active through the exit
    // transition at all (not just gating it correctly) is what stops a
    // themed-subtree popover from losing its tokens mid-exit.
    () => mounted && (open || exitState.renderPanel),
  );

  const reducedMotion = useReducedMotion();
  // Shared anchored-overlay exit-transition lifecycle (OVERLAY-POLICY.md §
  // "Transition lifecycle"): keeps the panel mounted for the duration of its
  // exit transition and generation-guards a reopen mid-close.
  const exitState = createAnchoredOverlayExitState({
    getOpen: () => open,
    getPanelElement: () => panelElement,
    getReducedMotion: () => reducedMotion.current,
    // Clear both retained snapshots once a closing session genuinely
    // finishes — otherwise a later reopen without a fresh anchor (e.g. the
    // consumer never re-supplies a trigger) would resurrect the disconnected
    // element/target from the PREVIOUS session. The render gate would mount
    // and position a panel for what is effectively an anchorless open, even
    // though the open-lifecycle effect below correctly refuses to register
    // Escape or manage focus for it (it's gated on the live `anchorElement`,
    // not this fallback).
    // `lastPositionStyle` is cleared here too (CIN-376 round 19 review),
    // for the same reason as the anchor/portal-target snapshots above: a
    // LATER session (a moved or replaced trigger, or the same trigger
    // repositioned) that closes before its own first `computePosition`
    // ever resolves would otherwise fall back to the PREVIOUS session's
    // stale position — `resolvedPositionStyle` would look valid (non-empty)
    // and `data-cinder-has-position` would stay set, so the closing CSS
    // would force the panel visible and fade it out at coordinates that
    // belonged to a different session entirely, not simply hide it (which
    // is the correct behavior for a session that was never genuinely
    // positioned).
    onClosed: () => {
      lastAnchorElement = null;
      lastResolvedPortalTarget = null;
      lastPositionStyle = '';
      // The bottom Drawer reports its own exit (below): this anchored
      // lifecycle had no panel to wait on, so it finished at once.
      if (inDrawer) return;
      // Lets a consumer composing Popover (e.g. Combobox's listbox/empty-state
      // panels) decouple its own wrapping `{#if}` from the live open state
      // (CIN-376 round 20 review): a composed `{#if listboxVisible}` keyed
      // directly on `open` destroyed the whole Popover instance before its
      // own retained-exit lifecycle ever got a chance to run.
      onExitComplete?.();
    },
  });

  // Settled once per open session, after the trigger has bound. A popover inside a modal never
  // becomes a sheet. Elsewhere one that takes focus and opens below `sheetBelow` uses the bottom
  // Drawer. A popover that preserves trigger focus docks its own panel, since a modal Drawer would
  // make the trigger inert.
  let sheetChosen = false;
  $effect.pre(() => {
    if (!open) {
      sheetChosen = false;
      return;
    }
    if (sheetChosen) return;
    // Read the DOM without caching the positioning anchor before the snippet
    // updates. Its button can become enabled in the same render that opens it.
    const anchor = resolveTriggerAnchor() ?? triggerWrapper;
    if (!anchor) return;
    untrack(() => {
      mayDock = !anchorIsInModalDialog(anchor);
      // A served panel is never drawn a second time, so it docks itself and no Drawer replaces it.
      inDrawer = mayDock && narrowViewport.current && focusManagement === 'panel' && !served;
    });
    sheetChosen = true;
  });
  // The Close button leaves with the sheet. Focus on it goes to the panel first, where it would
  // otherwise fall to the page.
  $effect.pre(() => {
    if (sheetForm !== 'anchored') return;
    const panel = untrack(() => panelElement);
    if (panel?.querySelector(':scope > .cinder-popover__sheet-close:focus')) panel.focus();
  });
  // A panel the stylesheet still places is docked by the stylesheet too.
  const dockedByScript = $derived(sheetForm === 'docked' && !stylesheetPlaced);
  /** How much of the top of a docked sheet its title or Close button lies over. */
  let titleCover = $state<{ pixels: number; scrolls: boolean }>();

  /** Measures a sheet's title again whenever it, or the sheet, changes size. */
  const measureSheetTitle: Attachment<HTMLElement> = (title) => {
    const panel = title.parentElement;
    if (!panel || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      // A closed sheet has no size to measure.
      if (!title.offsetHeight) return;
      const padding = parseFloat(getComputedStyle(panel).paddingBlockStart) || 0;
      const cover = title.offsetHeight + padding;
      const scrolls = cover > panel.clientHeight / 2;
      // With the title gone, only the Close button stays.
      const close = panel.querySelector<HTMLElement>(':scope > .cinder-popover__sheet-close');
      titleCover = { pixels: scrolls ? (close?.offsetHeight ?? 0) + padding : cover, scrolls };
    });
    observer.observe(title);
    observer.observe(panel);
    return () => observer.disconnect();
  };

  // A browser without popovers reads `:popover-open` as an invalid selector.
  function isShowing(panel: HTMLElement): boolean {
    return panel.matches(':popover-open');
  }

  // Takes over the served panel. One a person opened before this script stays as it is, reported
  // open, until it closes: changing its mode would close it.
  $effect(() => {
    untrack(() => {
      popoverSupported = 'showPopover' in HTMLElement.prototype;
    });
  });
  $effect(() => {
    if (!stylesheetPlaced) return;
    const panel = untrack(() => panelElement);
    if (!panel || !isShowing(panel)) {
      browserPlaced = false;
      return;
    }
    untrack(() => setOpen(true));
    // `toggle` is queued, so the one for the opening may still be on its way.
    const release = (): void => {
      if (isShowing(panel)) return;
      setOpen(false);
      browserPlaced = false;
    };
    panel.addEventListener('toggle', release);
    return () => panel.removeEventListener('toggle', release);
  });

  // From here the script alone shows and hides a served panel, and it hides it only once the exit
  // transition is over.
  $effect(() => {
    const panel = panelElement;
    if (!served || !panel) return;
    if (browserPlaced) {
      if (!open && !exitState.renderPanel && isShowing(panel)) panel.hidePopover();
      return;
    }
    const wanted = exitState.renderPanel && Boolean(resolvedAnchorElement);
    if (wanted && !isShowing(panel)) {
      // Before showing, not after: the template writes this later, and changing the mode of an
      // open popover closes it.
      panel.popover = 'manual';
      panel.showPopover();
    } else if (!wanted && isShowing(panel)) panel.hidePopover();
  });

  const anchoredOverlay = createAnchoredOverlay({
    // Gated on `exitState.renderPanel`, not `exitState.isClosing`: `$effect`s
    // (where `exitState.sync()` runs, and where `isClosing` actually flips
    // true) fire after a render has already committed. On every ordinary
    // close, `open` becomes `false` in THIS render, one tick before
    // `exitState.sync()` ever runs — so `isClosing` still reads its
    // pre-close (false) value here, and `createAnchoredOverlay` would
    // briefly take its closed path, hitting the
    // `[data-cinder-position-ready='false']` CSS rule and disappearing for
    // a tick before the async Floating UI recomputation restores it,
    // interrupting the fade. `renderPanel` doesn't have this lag: it's a
    // plain `$state` that's already `true` from the prior render and isn't
    // reset until the completion callback actually fires. Matches the fix
    // SelectionPopover already applies for the same effect-ordering race.
    //
    // `anchor()` reads `resolvedAnchorElement`, which depends on
    // `anchorElement` above — that derived now reads `open` only through the
    // same `open || exitState.renderPanel` union (not the raw prop), so an
    // ordinary close no longer invalidates this effect on its own; it only
    // recomputes when a session genuinely starts or fully ends.
    //
    // `open()` itself is `exitState.renderPanel` ALONE, not `open ||
    // exitState.renderPanel`: this callback runs directly inside
    // `createAnchoredOverlay`'s own positioning `$effect`
    // (`anchored-overlay.svelte.ts`), so reading the raw `open` prop here —
    // even behind an `||` whose overall result doesn't change — still
    // subscribes THAT effect to `open` as a fine-grained dependency (Svelte
    // tracks every signal a `$effect` reads during its run, not just whether
    // the callback's return value changed). `renderPanel` is already `true`
    // throughout an entire open session (`sync()` sets it eagerly, before
    // `isClosing` ever flips) and only changes value at genuine session
    // boundaries, so it alone is both sufficient and stable — no direct
    // `open` read, no spurious effect invalidation on ordinary closes.
    open: () => exitState.renderPanel && !stylesheetPlaced,
    anchor: () => resolvedAnchorElement,
    // A served panel opens in the top layer, inside a dialog too, where only `fixed` holds.
    strategy: () => (served ? 'fixed' : undefined),
    // The panel is never taller than the room it has, or what ran off the screen could not be
    // scrolled to: a phone turned on its side leaves less of it than most panels need (COR-3718).
    size: () => true,
    sizeMinBlockSize: () => (focusManagement === 'panel' ? SMALLEST_SCROLLING_PANEL : 0),
    panel: () => panelElement,
    arrow: () => arrowElement,
    placement: () => placement as Placement,
    offset: () => offset,
    arrowVisible: () => arrowVisible,
    widthMode: () => widthMode,
  });

  // Snapshot of the last non-empty computed position style. A consumer
  // changing a positioning INPUT (`placement`, `offset`, `widthMode`, ...)
  // in the same update that closes the Popover invalidates
  // `createAnchoredOverlay`'s effect — its cleanup resets both
  // `positionReady` AND `positionStyle` to their empty values before the
  // asynchronous Floating UI recomputation restores them. `popover.css`'s
  // `visibility: visible` override (CIN-376 round 16) already stops the
  // retained panel from disappearing in that gap, but with no positioning
  // fallback the panel would still jump to its unpositioned fixed-origin
  // location while fading — visible, but in the wrong place. Falling back
  // to the last real computed style whenever the current one is empty
  // covers this: a genuine fresh recompute (open, resize, anchor change)
  // overwrites it again within the same reactive flush, so there's no
  // meaningful staleness window outside this transient invalidation gap.
  let lastPositionStyle = $state('');
  $effect(() => {
    if (anchoredOverlay.positionStyle) {
      lastPositionStyle = anchoredOverlay.positionStyle;
    }
  });
  const resolvedPositionStyle = $derived(anchoredOverlay.positionStyle || lastPositionStyle);

  // Whether the panel beside its trigger holds more than it has the room to show. An arrow hangs
  // outside the box, so a panel that scrolls draws none.
  const contentCut = $derived(sheetForm === 'anchored' && anchoredOverlay.scrolls);
  // Whether a served panel clips and scrolls: one that draws an arrow does so only when it must.
  const scrollsItself = $derived(stylesheetPlaced || dockedByScript || !arrowVisible || contentCut);
  // With nothing in it that takes focus, the scrolling panel does, so the keyboard can scroll it.
  $effect(() => {
    if (!panelElement) return;
    panelElement.tabIndex = contentCut && !findFirstFocusable(panelElement) ? 0 : -1;
  });

  // A window that grows gives a docked sheet room for all of its content before the panel goes back
  // to its trigger, where it is capped again. The browser takes the scrolling away in between, so
  // the panel is scrolled back once it has the form and the size that go with the window.
  let scrolledTo = 0;
  let scrolledAtHeight = 0;
  let drawnForm: typeof sheetForm | undefined;
  let scrollsBack = false;
  $effect(() => {
    const panel = panelElement;
    if (!panel) return;
    const keepPlace = () => {
      const { scrollTop, scrollHeight, clientHeight } = panel;
      // A panel of another height, scrolled less and to its very end, was moved there by its size
      // and not by a person.
      const cutShort = scrollTop < scrolledTo && scrollTop + clientHeight >= scrollHeight - 1;
      if (cutShort && clientHeight !== scrolledAtHeight) return;
      scrolledTo = scrollTop;
      scrolledAtHeight = clientHeight;
      scrollsBack = false;
    };
    panel.addEventListener('scroll', keepPlace, { passive: true });
    return () => panel.removeEventListener('scroll', keepPlace);
  });
  $effect(() => {
    if (!open) {
      scrolledTo = 0;
      drawnForm = undefined;
      scrollsBack = false;
      return;
    }
    if (drawnForm !== undefined && drawnForm !== sheetForm) scrollsBack = scrolledTo > 0;
    drawnForm = sheetForm;
    // The anchored panel's cap arrives with its position.
    void resolvedPositionStyle;
    const panel = untrack(() => panelElement);
    if (scrollsBack && panel) panel.scrollTop = scrolledTo;
  });

  // True once the mount has reached the DOM.
  let mountRendered = $state(false);
  $effect(() => {
    mounted = true;
    void tick().then(() => (mountRendered = true));
  });

  $effect(() => {
    exitState.sync();
  });

  onDestroy(() => {
    exitState.destroy();
  });

  const dismissOnOutsideMousedown = $derived(
    createClickOutside({
      handler: () => {
        setOpen(false);
      },
      enabled: () => open,
      eventType: 'mousedown',
      capture: true,
      // Use the open-time snapshot so a swapped/removed trigger does not cause
      // unexpected close when the user mouses down on the original opener.
      // Also treat the portal scope itself as inside: a descendant overlay
      // (nested Popover, SpeedDial, or collapsed Navigation) that resolves
      // its own portal target to this panel's `${panelId}-scope` becomes a
      // *sibling* of `panelElement` under that scope container, not a
      // descendant of it, so a mousedown inside the descendant surface must
      // be excluded here too or it would close this panel first.
      ignoreRefs: [
        () => resolvedAnchorAtOpen ?? null,
        () => portalScopeElement ?? null,
        ...outsideClickIgnoreRefs,
      ],
    }),
  );

  function moveFocusIntoPanel(): boolean {
    if (isDestroyed || !panelElement) return false;
    // A docked sheet's Close button comes first in the panel, and is focused only when it is all
    // there is: Enter just after opening would close the sheet.
    const focusable =
      initialFocus?.(panelElement) ??
      findFirstFocusable(panelElement, '.cinder-popover__sheet-close') ??
      findFirstFocusable(panelElement);
    const target = focusable && panelElement.contains(focusable) ? focusable : panelElement;
    target.focus();
    if (document.activeElement === target) return true;
    const fallback = focusable ? findFirstFocusable(panelElement) : null;
    if (fallback && fallback !== target) {
      fallback.focus();
      if (document.activeElement === fallback) return true;
    }
    panelElement.focus();
    return document.activeElement === panelElement;
  }

  // Effect: open lifecycle (captures focus, registers Escape + outside-mousedown).
  // Gated on anchorElement so a no-anchor open session does not push onto the
  // shared escape stack or steal mousedowns from other visible overlays — the
  // panel itself won't render without an anchor.
  $effect(() => {
    if (!open) return;
    if (!anchorElement) return;
    // The bottom Drawer owns focus, Escape, and focus restoration itself.
    if (inDrawer) return;
    // Snapshot focusManagement at open time. untrack so a consumer changing the
    // prop while open (even via a parent re-render) does not tear down and re-run
    // this effect — matching the resolvedAnchorAtOpen snapshot below.
    openSessionFocusManagement = untrack(() => focusManagement);
    // A person who opened the panel before this script is wherever they are in it already.
    if (openSessionFocusManagement === 'panel' && !untrack(() => stylesheetPlaced)) {
      capturedFocus = captureFocus();
      pendingInitialFocus = true;
    } else {
      capturedFocus = null;
      pendingInitialFocus = false;
    }
    // Snapshot the anchor at open time. untrack so anchor/trigger changes while
    // open don't retrigger this effect; positioning rebind is the positioning
    // effect's responsibility.
    resolvedAnchorAtOpen = untrack(() => anchorElement);
    // Skip the Escape registration entirely when a parent owns Escape (e.g.
    // Combobox passes closeOnEscape={false}); registering here would put the
    // Popover on top of the shared stack and shadow the parent's handler while
    // options are visible.
    const releaseEscape = closeOnEscape
      ? pushEscapeHandler(() => {
          setOpen(false);
        })
      : () => {};

    return () => {
      releaseEscape();
      pendingInitialFocus = false;
      if (isDestroyed) {
        capturedFocus = null;
        resolvedAnchorAtOpen = null;
        return;
      }
      if (openSessionFocusManagement === 'panel') {
        // Preserve the 3-candidate priority order; the shared helper enforces
        // the per-candidate connection/ownership check so we no longer need
        // the inline `.isConnected` guards.
        const candidates: Array<HTMLElement | null> = [
          triggerRef,
          resolvedAnchorAtOpen,
          capturedFocus,
        ];
        for (const candidate of candidates) {
          if (restoreFocusTo(candidate)) break;
        }
      }
      capturedFocus = null;
      resolvedAnchorAtOpen = null;
    };
  });

  // Effect: state-driven initial-focus move. Fires once per open session when
  // the panel mounts, the anchor resolves, and positioning is ready — so focus
  // never lands in invisible content.
  $effect(() => {
    if (isDestroyed) return;
    if (openSessionFocusManagement !== 'panel') return;
    if (
      !open ||
      !panelElement ||
      !anchorElement ||
      !anchoredOverlay.positionReady ||
      !pendingInitialFocus
    ) {
      return;
    }
    if (moveFocusIntoPanel()) pendingInitialFocus = false;
  });

  // Effect: dev-only guidance warnings. Single effect, fires on each open
  // transition; the cost of repeat warnings is acceptable for dev mode.
  $effect(() => {
    if (!open) return;
    if (!anchorElement) {
      devWarn(
        '[cinder/popover] open without a trigger anchor. ' +
          'Provide either a `trigger` snippet with a focusable child or a `triggerRef`.',
      );
    }
    if (role === 'dialog' && !label && !ariaLabelledby) {
      devWarn(
        '[cinder/popover] role="dialog" without `label` or `ariaLabelledby` falls back to ' +
          'aria-label="Popover". Pass a descriptive name for production usage.',
      );
    }
    if (role === 'listbox' && wireTriggerAria) {
      devWarn(
        '[cinder/popover] role="listbox" only sets the surface role. ' +
          'You must render role="option" children and own selection/keyboard semantics. ' +
          'See popover.a11y.md §Role.',
      );
    }
  });

  // Effect: trigger ARIA wiring. Captures pre-existing values and restores on
  // teardown so consumers can manage their own attributes through changes.
  $effect(() => {
    if (!wireTriggerAria) return;
    // Written again once mounted: `popovertarget` leaving the button re-runs its attribute spread,
    // which takes off what was set on it from outside.
    void mountRendered;
    const target = anchorElement;
    if (!target) return;
    const prior = {
      expanded: target.getAttribute('aria-expanded'),
      controls: target.getAttribute('aria-controls'),
      haspopup: target.getAttribute('aria-haspopup'),
    };

    target.setAttribute('aria-expanded', String(open));
    const mappedHaspopup = role === 'group' ? null : role === 'listbox' ? 'listbox' : 'dialog';
    if (mappedHaspopup) target.setAttribute('aria-haspopup', mappedHaspopup);
    else target.removeAttribute('aria-haspopup');
    if (open) target.setAttribute('aria-controls', panelId);
    else target.removeAttribute('aria-controls');

    return () => {
      for (const [name, value] of Object.entries({
        'aria-expanded': prior.expanded,
        'aria-controls': prior.controls,
        'aria-haspopup': prior.haspopup,
      })) {
        if (value === null) target.removeAttribute(name);
        else target.setAttribute(name, value);
      }
    };
  });
</script>

{#snippet sheetControls()}
  {#if role !== 'listbox' && closeButtonVisible}
    <!-- A docked sheet has left its trigger and has no scrim to press, so it draws its own way out.
       A listbox surface may hold only options, so it keeps Escape and the outside press. -->
    <button
      type="button"
      class="cinder-popover__sheet-close"
      aria-label="Close"
      popovertarget={served && !mounted ? panelId : undefined}
      popovertargetaction={served && !mounted ? 'hide' : undefined}
      onclick={() => setOpen(false)}
    >
      <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
        <path
          d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z"
        />
      </svg>
    </button>
  {/if}
  {#if label && titleVisible}
    <!-- The panel already carries `label` as its accessible name; the visible title repeats it. -->
    <div class="cinder-popover__sheet-title" aria-hidden="true" {@attach measureSheetTitle}>
      {label}
    </div>
  {/if}
{/snippet}

{#snippet arrow()}
  {#if arrowVisible}
    <span
      bind:this={arrowElement}
      class="cinder-popover__arrow"
      aria-hidden="true"
      style={anchoredOverlay.arrowStyle}
    ></span>
  {/if}
{/snippet}

{#if trigger}
  <!-- A span, not a div: a browser moves a div out of a paragraph, where a citation sits. -->
  <span
    bind:this={triggerWrapper}
    class="cinder-popover__trigger"
    style={stylesheetPlaced ? `--_cinder-popover-anchor: ${anchorName}` : undefined}
    data-cinder-served={served ? '' : undefined}
    data-cinder-anchor={stylesheetPlaced ? '' : undefined}
    data-cinder-portal-owner={open ? `${panelId}-scope` : undefined}
  >
    {@render trigger({
      popovertarget: served && !mounted ? panelId : undefined,
      'data-cinder-popover-opener': served ? '' : undefined,
    })}
  </span>
{/if}

{#if served}
  <!-- One element from the server's HTML to the end: never moved, replaced or portaled. -->
  <div
    bind:this={panelElement}
    {@attach dismissOnOutsideMousedown}
    {@attach keepPressesFromLabel}
    id={panelId}
    popover={browserPlaced ? 'auto' : 'manual'}
    {role}
    aria-label={resolvedAriaLabel}
    aria-labelledby={ariaLabelledby}
    aria-hidden={exitState.isClosing ||
    (!stylesheetPlaced &&
      exitState.renderPanel &&
      !dockedByScript &&
      !anchoredOverlay.positionReady)
      ? 'true'
      : undefined}
    inert={exitState.isClosing ? true : undefined}
    class={classNames(
      'cinder-_floating-surface',
      'cinder-popover',
      scrollsItself && 'cinder-_scroll-fade',
      className,
    )}
    {@attach scrollsItself ? overflowFade() : undefined}
    data-cinder-portal-owner={`${panelId}-scope`}
    data-cinder-placement={anchoredOverlay.resolvedPlacement}
    data-cinder-width={widthMode}
    data-cinder-arrow={arrowVisible ? '' : undefined}
    data-cinder-served={stylesheetPlaced ? '' : undefined}
    data-cinder-served-sheet={stylesheetPlaced && sheetBreakpoint === PHONE_VIEWPORT_BREAKPOINT
      ? ''
      : undefined}
    data-cinder-position-ready={stylesheetPlaced || !exitState.renderPanel
      ? undefined
      : anchoredOverlay.positionReady}
    data-cinder-closing={exitState.isClosing ? '' : undefined}
    data-cinder-has-position={!stylesheetPlaced && resolvedPositionStyle ? '' : undefined}
    data-cinder-sheet={dockedByScript ? 'docked' : undefined}
    data-cinder-scrolls={contentCut ? '' : undefined}
    data-cinder-title-scrolls={titleCover?.scrolls ? '' : undefined}
    style:--_cinder-popover-title-cover={titleCover && `${titleCover.pixels}px`}
    style={stylesheetPlaced
      ? `--_cinder-popover-anchor: ${anchorName}; --_cinder-popover-offset: ${offset}px;`
      : dockedByScript
        ? undefined
        : resolvedPositionStyle || undefined}
    tabindex="-1"
  >
    {#if stylesheetPlaced || dockedByScript}
      {@render sheetControls()}
    {/if}
    {@render children()}
    {@render arrow()}
  </div>
{:else if inDrawer}
  <Drawer
    bind:open={() => open, setOpen}
    placement="bottom"
    title={drawerTitle}
    {...ariaLabelledby === undefined ? {} : { ariaLabelledby }}
    triggerRef={resolvedAnchorElement}
    dragHandleVisible
    {closeButtonVisible}
    class="cinder-popover__sheet"
    onExitComplete={() => onExitComplete?.()}
  >
    <!-- The Drawer is the dialog, so a dialog popover's content needs no
         second dialog role; the id stays so the trigger's aria-controls
         still names the content. -->
    <div
      id={panelId}
      role={role === 'dialog' ? undefined : role}
      aria-label={role === 'dialog' ? undefined : resolvedAriaLabel}
      aria-labelledby={role === 'dialog' ? undefined : ariaLabelledby}
      class={classNames('cinder-popover__sheet-content', className)}
      data-cinder-sheet="drawer"
      {@attach markInitialSheetFocus}
    >
      {@render children()}
    </div>
  </Drawer>
{:else if mounted && exitState.renderPanel && resolvedAnchorElement}
  <!-- The panel sits inside the scope from the start, so this block has one root. Svelte removes a
       block by walking `nextSibling` from its first root to its last: two roots, with the first
       moved to `document.body`, took every later node of the body with them (COR-3550). -->
  <div
    bind:this={portalScopeElement}
    {@attach portalScopeAttachment}
    id={`${panelId}-scope`}
    class={classNames('cinder-popover__portal-scope', portalScopeClass)}
    style={`display: contents;${inheritedPortalStyle.style}`}
  >
    <div
      bind:this={panelElement}
      {@attach dismissOnOutsideMousedown}
      id={panelId}
      {role}
      aria-label={resolvedAriaLabel}
      aria-labelledby={ariaLabelledby}
      aria-hidden={(sheetForm === 'docked' || anchoredOverlay.positionReady) && !exitState.isClosing
        ? undefined
        : 'true'}
      inert={exitState.isClosing ? true : undefined}
      class={classNames(
        'cinder-_floating-surface',
        'cinder-popover',
        contentCut && 'cinder-_scroll-fade',
        className,
      )}
      {@attach contentCut ? overflowFade() : undefined}
      data-cinder-portal-owner={`${panelId}-scope`}
      data-cinder-placement={anchoredOverlay.resolvedPlacement}
      data-cinder-position-ready={anchoredOverlay.positionReady}
      data-cinder-closing={exitState.isClosing ? '' : undefined}
      data-cinder-has-position={resolvedPositionStyle ? '' : undefined}
      data-cinder-sheet={sheetForm === 'docked' ? 'docked' : undefined}
      data-cinder-scrolls={contentCut ? '' : undefined}
      style={sheetForm === 'docked' ? undefined : resolvedPositionStyle}
      tabindex="-1"
    >
      {#if sheetForm === 'docked'}
        {@render sheetControls()}
      {/if}
      {@render children()}
      {@render arrow()}
    </div>
  </div>
{/if}
