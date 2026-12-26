<script lang="ts" module>
  export type { TooltipPlacement, TooltipProps } from './tooltip.types.ts';
</script>

<script lang="ts">
  import type { TooltipProps } from './tooltip.types.ts';
  import { onDestroy } from 'svelte';
  import type { Attachment } from 'svelte/attachments';
  import type { Placement } from '@floating-ui/dom';
  import { createAnchoredOverlay } from '@lostgradient/foundation/_internal/anchored-overlay.svelte.ts';
  import { createAnchoredOverlayExitState } from '@lostgradient/foundation/_internal/anchored-overlay-exit.svelte.ts';
  import { pushEscapeHandler } from '@lostgradient/foundation/_internal/overlay.ts';
  import { setTooltipTriggerContext } from '@lostgradient/foundation/_internal/tooltip-trigger-context.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { useReducedMotion } from '@lostgradient/foundation/utilities/use-reduced-motion.svelte.ts';
  import { createPortalAttachment } from '@lostgradient/portal/components/portal/index.ts';
  import { findNearestOpenTopLayer } from '@lostgradient/portal/components/portal/portal.utilities.svelte.ts';
  import './tooltip.css';

  let {
    text,
    placement = 'top',
    describe = true,
    closeOnPress = true,
    class: className,
    triggerRef = null,
    children,
  }: TooltipProps = $props();

  // The wrapped trigger knows it has a tooltip, so a control that names itself in its own tooltip
  // (CopyButton) does not draw a second one inside this one.
  setTooltipTriggerContext();

  /**
   * Anchor-by-reference mode: the consumer owns the trigger's placement, so the
   * Tooltip renders only its panel. See {@link TooltipProps.triggerRef}.
   *
   * Retained through a closing session, not read directly off `triggerRef`:
   * a consumer can clear `triggerRef` (e.g. unmount the referenced element)
   * in the same update that starts a close. Reading `triggerRef != null`
   * directly would flip `isDetached` to `false` mid-fade, switching the
   * template from the detached branch to the wrapping branch — discarding
   * the retained panel and its exit transition entirely, even though
   * `exitState.renderPanel` correctly says a session is still closing.
   * Mirrors Popover's `lastAnchorElement` retention pattern.
   */
  let lastIsDetached = $state(false);
  $effect(() => {
    if (triggerRef != null) {
      lastIsDetached = true;
      return;
    }
    // Only clear once there's no active (open or closing) session to retain
    // it for — same effect-ordering reason as Popover's snapshots: gating on
    // `exitState.renderPanel` here (not `visible`/`exitState.isClosing`)
    // reads the CURRENT retention need rather than a one-tick-stale value.
    if (!exitState.renderPanel) {
      lastIsDetached = false;
    }
  });
  // `children === undefined` (COR-1219): a pure triggerRef consumer never
  // passes `children` — there is nothing for the wrapping branch to wrap. Once
  // `triggerRef` is cleared for good (not swapped, and the closing session
  // above has finished retaining it), `lastIsDetached` resets to `false` and
  // this would otherwise fall through to the wrapping branch anyway, which
  // renders an EMPTY `.cinder-tooltip-wrapper` and — because
  // `resolveAnchorElement` falls back to the wrapper itself when it finds no
  // focusable child — `attachWrapper` wires that empty wrapper's own
  // `aria-describedby` to the (now hidden, anchor-less) panel: a stale
  // association nothing ever tears down, since the wrapper never unmounts.
  const isDetached = $derived(triggerRef != null || lastIsDetached || children === undefined);

  /*
   * OVERLAY-POLICY.md's SSR rule is a HARD CONSTRAINT: overlays render nothing
   * on the server, whatever their initial state. Tooltip did not satisfy it —
   * the panel was always in the template — and an earlier revision of this
   * branch wrote itself a "documented exception" in tooltip.a11y.md instead,
   * on the belief that the panel had to exist server-side as the
   * `aria-describedby` target.
   *
   * It does not. `syncAriaDescribedBy` runs from an attachment (wrapping mode)
   * and an `$effect` (detached mode), both client-only, so the server renders
   * no `aria-describedby` either. Reference and target appear together after
   * hydration, and gating the panel leaves nothing dangling.
   */
  let hydrated = $state(false);
  $effect(() => {
    hydrated = true;
  });

  const tooltipId = $props.id();
  /**
   * A tooltip with no text has nothing to say: it renders no panel, links no
   * `aria-describedby` to its trigger, and never shows. A caller that gates its
   * hint (`text={reason ?? ''}`) otherwise leaves an empty `role="tooltip"` that
   * fails the accessible-name rule and describes the trigger with nothing.
   */
  const hasText = $derived(text.trim() !== '');
  const FOCUSABLE_SELECTOR = [
    'button:not([disabled])',
    'a[href]',
    'area[href]',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    'summary',
    'iframe',
    'object',
    'embed',
    'audio[controls]',
    'video[controls]',
    '[contenteditable]:not([contenteditable="false"])',
    '[tabindex]:not([tabindex="-1"])',
  ].join(', ');

  // Controls whose press does something. A trigger that is none of these, such as cut text or a
  // risk icon, has nothing to press: a tap is how a touch screen opens its tooltip. A field a
  // person types in is left out too, so its hint stays while they type.
  const PRESSABLE_SELECTOR = [
    'button',
    'a[href]',
    'area[href]',
    'select',
    'summary',
    'input:is([type="button"], [type="submit"], [type="reset"], [type="image"], [type="checkbox"], [type="radio"], [type="file"], [type="color"])',
    '[role="button"]',
    '[role="link"]',
    '[role="menuitem"]',
    '[role="menuitemcheckbox"]',
    '[role="menuitemradio"]',
    '[role="option"]',
    '[role="tab"]',
    '[role="switch"]',
    '[role="checkbox"]',
    '[role="radio"]',
  ].join(', ');

  let visible = $state(false);
  // The anchor last pressed, until the pointer or focus arrives again. Only the detached replay
  // below reads it: every other way of showing is such an arrival.
  let pressedAnchor: HTMLElement | null = null;
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  let releasePendingEscapeListener: (() => void) | undefined;
  let wrapperElement: HTMLSpanElement | undefined = $state();
  let tooltipElement: HTMLSpanElement | undefined = $state();
  let arrowElement: HTMLSpanElement | undefined = $state();
  let anchorElement = $state<HTMLElement | null>(null);

  function releasePendingEscape() {
    releasePendingEscapeListener?.();
    releasePendingEscapeListener = undefined;
  }

  function clearPendingShow() {
    clearTimeout(showTimer);
    showTimer = undefined;
    releasePendingEscape();
  }

  function handlePendingEscapeKeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    clearPendingShow();
  }

  function registerPendingEscape() {
    releasePendingEscape();
    document.addEventListener('keydown', handlePendingEscapeKeydown, { capture: true });
    releasePendingEscapeListener = () => {
      document.removeEventListener('keydown', handlePendingEscapeKeydown, { capture: true });
    };
  }

  function show() {
    clearPendingShow();
    // A tooltip with no text has nothing to say: an empty panel is a `role="tooltip"` node with no
    // accessible name, so a trigger whose reason is sometimes absent (a gate with no reason once it
    // opens) never shows one.
    if (!hasText) return;
    registerPendingEscape();
    showTimer = setTimeout(() => {
      showTimer = undefined;
      releasePendingEscape();
      visible = true;
    }, 100);
  }

  function hide() {
    clearPendingShow();
    visible = false;
  }

  // Listened for in the capture phase, so a trigger that stops its click still closes the tooltip.
  // An `aria-disabled` control does nothing when pressed, and its tooltip often says why.
  function handlePress(event: Event) {
    if (!closeOnPress || !(event.target instanceof Element)) return;
    // `closest` climbs past the trigger: cut text inside a link or a tab has nothing of its own to
    // press, so a control the trigger doesn't contain is not its control.
    const control = event.target.closest(PRESSABLE_SELECTOR);
    if (control === null || !(event.currentTarget as Node).contains(control)) return;
    if (control.getAttribute('aria-disabled') === 'true') return;
    pressedAnchor = anchorElement;
    hide();
  }

  function handleMouseEnter() {
    pressedAnchor = null;
    show();
  }

  function handleMouseLeave() {
    // A touch tap can synthesize mouseleave while the trigger keeps focus.
    if (anchorElement?.contains(document.activeElement)) return;
    hide();
  }

  function handleFocusIn() {
    pressedAnchor = null;
    show();
  }

  function handleFocusOut() {
    pressedAnchor = null;
    // Native `focusout` can fire SYNCHRONOUSLY as a side effect of Svelte
    // removing the still-focused trigger from the DOM — a consumer clearing
    // or swapping `triggerRef` via their own reactive state (COR-1219) is the
    // detached-mode case; a wrapped child's own `{#if}` closing is the other.
    // That lands this handler inside Svelte's own effect-teardown call stack,
    // where writing `$state` throws `state_unsafe_mutation`. Deferring to a
    // microtask lets that teardown finish first — by the time this runs,
    // Svelte's reactive graph is back in a stable state. An ordinary blur
    // (nothing being torn down) is unaffected: the deferral is imperceptible,
    // and every existing focusout assertion already awaits/`waitFor`s it.
    queueMicrotask(hide);
  }

  // WAI-ARIA APG: tooltips must be dismissible via Escape without losing
  // pointer or focus on the trigger. Hide the tooltip but don't blur — the
  // user keeps interacting with the trigger.
  function handleEscape(event: KeyboardEvent | undefined = undefined) {
    hide();
    event?.preventDefault();
  }

  function isFocusableCandidate(element: HTMLElement): boolean {
    if (element.matches(':disabled')) return false;
    return !element.closest('[hidden], [inert], [aria-hidden="true"]');
  }

  function resolveAnchorElement(container: HTMLElement): HTMLElement {
    const candidates = container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
    for (const candidate of candidates) {
      if (isFocusableCandidate(candidate)) return candidate;
    }
    return container;
  }

  function syncAriaDescribedBy(focusable: HTMLElement): () => void {
    const existing = focusable.getAttribute('aria-describedby');
    const ids = existing ? existing.split(' ').filter(Boolean) : [];
    if (!ids.includes(tooltipId)) {
      focusable.setAttribute('aria-describedby', [...ids, tooltipId].join(' '));
    }

    return () => {
      const current = focusable.getAttribute('aria-describedby');
      if (!current) return;
      const remaining = current
        .split(' ')
        .filter((id) => id !== tooltipId)
        .join(' ');
      if (remaining) {
        focusable.setAttribute('aria-describedby', remaining);
      } else {
        focusable.removeAttribute('aria-describedby');
      }
    };
  }

  /**
   * Detached mode's equivalent of `attachWrapper`: bind the same show/hide and
   * `aria-describedby` behavior to an element this component does not render.
   * Keyed on the element identity so a re-render with a new ref rebinds.
   */
  $effect(() => {
    const trigger = triggerRef;
    if (trigger == null) return;
    anchorElement = trigger;
    const teardownAriaDescribedBy = describe && hasText ? syncAriaDescribedBy(trigger) : undefined;
    trigger.addEventListener('mouseenter', handleMouseEnter);
    trigger.addEventListener('mouseleave', handleMouseLeave);
    trigger.addEventListener('focusin', handleFocusIn);
    trigger.addEventListener('focusout', handleFocusOut);
    trigger.addEventListener('click', handlePress, true);
    // A reactive detached anchor can be rebound while it already owns focus (for example when a
    // tool rail refreshes its canonical row). The new listener cannot observe the focusin that
    // happened on the previous node, so replay the focus state at bind time. A trigger pressed since
    // focus arrived stays closed.
    if (document.activeElement === trigger && pressedAnchor !== trigger) show();
    return () => {
      teardownAriaDescribedBy?.();
      trigger.removeEventListener('mouseenter', handleMouseEnter);
      trigger.removeEventListener('mouseleave', handleMouseLeave);
      trigger.removeEventListener('focusin', handleFocusIn);
      trigger.removeEventListener('focusout', handleFocusOut);
      trigger.removeEventListener('click', handlePress, true);
      // A hover/focus that started the pending (not-yet-visible) show timer,
      // immediately followed by the trigger itself being removed or swapped,
      // otherwise leaves that timer running with nothing left to cancel it —
      // `hide()` below only runs when `visible` is already true, which a
      // still-pending show never is. Left alone, it fires later and shows a
      // tooltip anchored to nothing (COR-1219).
      clearPendingShow();
      // If the trigger ref was CLEARED (not merely swapped to a different
      // element — checked against the live `triggerRef`, not the captured
      // `trigger`) while the tooltip is genuinely visible, force it to
      // start closing now. `lastIsDetached`/`exitState.renderPanel`
      // retention above exists ONLY to keep the panel positioned/mounted
      // through the resulting exit transition — without this, a triggerRef
      // cleared while `visible` was still true left the tooltip visibly
      // portaled against a removed trigger with no event source left to
      // ever dismiss it (no mouseleave/focusout can fire on an element
      // that's gone).
      if (triggerRef == null && visible) {
        hide();
      }
      // Don't null the anchor while a session is still closing: `anchor()`
      // below reads `anchorElement` directly, and `createAnchoredOverlay`
      // clears its position when `anchor()` returns null — nulling this the
      // instant `triggerRef` is cleared (same tick a close can start) would
      // strand the retained (detached-mode-retained, see `lastIsDetached`
      // above) panel with no positioning through its own exit transition.
      if (anchorElement === trigger && !exitState.renderPanel) anchorElement = null;
    };
  });

  const attachWrapper: Attachment<HTMLSpanElement> = (element) => {
    wrapperElement = element;
    const focusable = resolveAnchorElement(element);
    anchorElement = focusable;
    const teardownAriaDescribedBy =
      describe && hasText ? syncAriaDescribedBy(focusable) : undefined;
    element.addEventListener('click', handlePress, true);

    return () => {
      element.removeEventListener('click', handlePress, true);
      teardownAriaDescribedBy?.();
      // Same reasoning as the triggerRef effect's cleanup above: a wrapped
      // child removed while its hover/focus show is still pending (not yet
      // visible) otherwise leaves that timer to fire later against a wrapper
      // that no longer has the trigger that started it (COR-1219).
      clearPendingShow();
      if (wrapperElement === element) wrapperElement = undefined;
      if (anchorElement === focusable) anchorElement = null;
    };
  };

  const tooltipPortalAttachment = createPortalAttachment({
    /*
     * Gate the portal on visibility, so a Tooltip that is not showing leaves
     * nothing behind in `document.body`.
     *
     * Without this the panel was portaled on mount and stayed there for the
     * lifetime of the component — one detached `[role="tooltip"]` per Tooltip
     * instance accumulating in `document.body`. Every sibling overlay already
     * gates: Popover and HoverCard via
     * `{#if mounted && open && anchorElement}`, Portal/SpeedDial/Navigation/
     * DropdownMenu via an explicit `disabled` getter.
     *
     * `disabled` rather than wrapping the node in `{#if visible}`: the disabled
     * path calls `restoreInline()`, which returns the panel to its original
     * position inside the wrapper instead of unmounting it — so the
     * `aria-describedby` target keeps resolving while the tooltip is hidden.
     * Conditional rendering would break that association.
     *
     * This closes the CLIENT leak; the `hydrated` gate on the panel above is
     * what satisfies the SSR half of the policy.
     *
     * Gated on `visible`, NOT on `isTooltipExposed`: the latter also requires
     * `positionReady`, and position is computed against the portaled node — so
     * gating on it would deadlock a tooltip that can never be positioned
     * because it was never portaled.
     */
    disabled: () => !exitState.renderPanel,
    // A trigger inside an open dialog needs its tooltip in that dialog: everything in the document
    // body is painted behind it, whatever its z-index.
    target: () =>
      (anchorElement && findNearestOpenTopLayer(anchorElement, undefined, 'modal')) ??
      document.body,
    source: () => anchorElement ?? wrapperElement ?? null,
    inheritAttributes: true,
  });

  const reducedMotion = useReducedMotion();
  // Shared anchored-overlay exit-transition lifecycle (OVERLAY-POLICY.md §
  // "Transition lifecycle"). The tooltip element never unmounts, so
  // `renderPanel`/`isClosing` drive `data-cinder-visible`/`data-cinder-closing`
  // rather than an `{#if}` gate — but the a11y-visible fade-out still awaits
  // the real transition instead of snapping away via `visibility`.
  const exitState = createAnchoredOverlayExitState({
    getOpen: () => visible,
    getPanelElement: () => tooltipElement,
    getReducedMotion: () => reducedMotion.current,
  });

  const anchoredOverlay = createAnchoredOverlay({
    // Gated on `exitState.renderPanel`, not `exitState.isClosing`: `$effect`s
    // (where `exitState.sync()` runs, and where `isClosing` actually flips
    // true) fire after a render has already committed. Whenever a visible
    // tooltip closes, `visible` flips `false` in THIS render, one tick
    // before `exitState.sync()` ever runs — so `isClosing` still reads its
    // pre-close (false) value here, and `createAnchoredOverlay` would
    // briefly take its closed path, clearing `positionStyle`/`positionReady`
    // for a tick before the async Floating UI recomputation restores them —
    // the retained (`data-cinder-visible`) tooltip would start its fade from
    // an unpositioned fixed location. `renderPanel` doesn't have this lag.
    //
    // `open()` is `exitState.renderPanel` ALONE, not `visible ||
    // exitState.renderPanel`: this callback runs inside
    // `createAnchoredOverlay`'s own positioning `$effect`, so reading the
    // raw `visible` prop here — even behind an `||` whose overall result
    // doesn't change — still subscribes that effect to `visible` as a
    // fine-grained dependency (Svelte tracks every signal an effect reads
    // during its run, not just whether the return value changed), causing
    // it to briefly tear down/rebuild on every ordinary close. `renderPanel`
    // is already `true` throughout the whole open session and only changes
    // at genuine session boundaries — see Popover's `anchoredOverlay` for
    // the fuller explanation of this same fix (CIN-376 round 12).
    open: () => exitState.renderPanel,
    anchor: () => anchorElement,
    panel: () => tooltipElement,
    // The arrow points at the trigger, so a tooltip clamped against the viewport edge still says
    // which control it describes.
    arrow: () => arrowElement,
    placement: () => placement as Placement,
    offset: () => 8,
    widthMode: () => 'none',
  });

  // Snapshot of the last non-empty computed position style, mirroring
  // Popover's `lastPositionStyle` (CIN-376 round 17/18 review): a reactive
  // `placement` change while the tooltip is fading out still invalidates
  // `createAnchoredOverlay`'s effect even though `open()` above
  // (`exitState.renderPanel`) stays true — its cleanup synchronously clears
  // `positionStyle`/`positionReady` before the asynchronous recomputation
  // restores them, but `data-cinder-visible` keeps the tooltip painted
  // throughout, so without this the partially visible fixed element would
  // jump to its default `left: 0; top: 0` position during the exit. A
  // genuine fresh recompute overwrites this snapshot again within the same
  // reactive flush, so there's no meaningful staleness window outside this
  // transient invalidation gap.
  let lastPositionStyle = '';
  $effect(() => {
    if (anchoredOverlay.positionStyle) {
      lastPositionStyle = anchoredOverlay.positionStyle;
    }
  });
  const resolvedPositionStyle = $derived(anchoredOverlay.positionStyle || lastPositionStyle);

  const isTooltipExposed = $derived(visible && anchoredOverlay.positionReady);
  // A tooltip normally sits below popovers. Its trigger can itself belong to an open popover,
  // though, where the contextual chip is deliberately shown with that panel. Keep this elevation
  // limited to that composition so unrelated tooltips preserve the ordinary overlay ordering and
  // modal backdrops still remain above both. The trigger belongs to an open popover either as the
  // popover's own trigger (the wrapper) or as a control inside its panel; both carry the owner
  // attribute, and the panel case is the one a quick-settings chip lives in.
  const isAboveOpenPopover = $derived(
    visible &&
      anchorElement !== null &&
      anchorElement.closest(
        '.cinder-popover__trigger[data-cinder-portal-owner], .cinder-popover[data-cinder-portal-owner]',
      ) !== null,
  );

  onDestroy(clearPendingShow);
  onDestroy(() => {
    exitState.destroy();
  });

  $effect(() => {
    exitState.sync();
  });

  $effect(() => {
    if (!visible) return;
    return pushEscapeHandler(handleEscape);
  });
</script>

<!--
  Presentational positioning wrapper. The hover/focus handlers only toggle
  tooltip visibility; the accessible tooltip semantics live on the role="tooltip"
  span below and the consumer's trigger child. role="presentation" keeps this
  wrapper out of the accessibility tree.
-->
<!--
  Two forms. By default the Tooltip renders a presentational wrapper around its
  trigger and anchors to it. With `triggerRef` the consumer owns the trigger, so
  only the panel renders — which is how a Tooltip can be used somewhere its
  panel must not appear in the trigger's own subtree (a `role="listitem"`, a
  table cell). See `TooltipProps.triggerRef`.
-->
{#if isDetached}
  {#if hydrated && hasText}
    <!-- The panel is the component ROOT here, so it takes `class` — in the
         wrapping form below that lands on the wrapper instead. -->
    <span
      id={tooltipId}
      bind:this={tooltipElement}
      role="tooltip"
      class={classNames('cinder-tooltip', className)}
      aria-hidden={!isTooltipExposed}
      data-cinder-placement={visible ? anchoredOverlay.resolvedPlacement : placement}
      data-cinder-position-ready={anchoredOverlay.positionReady}
      data-cinder-visible={exitState.renderPanel ? '' : undefined}
      data-cinder-closing={exitState.isClosing ? '' : undefined}
      data-cinder-over-popover={isAboveOpenPopover ? '' : undefined}
      style={resolvedPositionStyle}
      {@attach tooltipPortalAttachment}
    >
      {text}<span
        bind:this={arrowElement}
        class="cinder-tooltip__arrow"
        aria-hidden="true"
        style={anchoredOverlay.arrowStyle}
      ></span>
    </span>
  {/if}
{:else}
  <span
    class={classNames('cinder-tooltip-wrapper', className)}
    role="presentation"
    onmouseenter={handleMouseEnter}
    onmouseleave={handleMouseLeave}
    onfocusin={handleFocusIn}
    onfocusout={handleFocusOut}
    data-cinder-placement={visible ? anchoredOverlay.resolvedPlacement : placement}
    {@attach attachWrapper}
  >
    {@render children?.()}
    {#if hydrated && hasText}
      <span
        id={tooltipId}
        bind:this={tooltipElement}
        role="tooltip"
        class="cinder-tooltip"
        aria-hidden={!isTooltipExposed}
        data-cinder-placement={visible ? anchoredOverlay.resolvedPlacement : placement}
        data-cinder-position-ready={anchoredOverlay.positionReady}
        data-cinder-visible={exitState.renderPanel ? '' : undefined}
        data-cinder-closing={exitState.isClosing ? '' : undefined}
        data-cinder-over-popover={isAboveOpenPopover ? '' : undefined}
        style={resolvedPositionStyle}
        {@attach tooltipPortalAttachment}
      >
        {text}<span
          bind:this={arrowElement}
          class="cinder-tooltip__arrow"
          aria-hidden="true"
          style={anchoredOverlay.arrowStyle}
        ></span>
      </span>
    {/if}
  </span>
{/if}
