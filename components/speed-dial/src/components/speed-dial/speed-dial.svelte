<script lang="ts" module>
  export type {
    SpeedDialContext,
    SpeedDialDirection,
    SpeedDialProps,
    SpeedDialSchemaProps,
  } from './speed-dial.types.ts';
</script>

<script lang="ts">
  import type { Placement } from '@floating-ui/dom';
  import { untrack } from 'svelte';
  import { createAnchoredOverlay } from '@lostgradient/foundation/_internal/anchored-overlay.svelte.ts';
  import { pushEscapeHandler } from '@lostgradient/foundation/_internal/overlay.ts';
  import { scrollEdgeFade } from '@lostgradient/foundation/utilities/attachments.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { handleRovingKeydown } from '@lostgradient/foundation/utilities/roving-tabindex.ts';
  import { useReducedMotion } from '@lostgradient/foundation/utilities/use-reduced-motion.svelte.ts';
  import FloatingAction from '@lostgradient/floating-action/components/floating-action/floating-action.svelte';
  import { createPortalAttachment } from '@lostgradient/portal/components/portal/index.ts';
  import {
    createInheritedPortalStyle,
    findNearestOpenTopLayer,
    isPortalSourceUnavailable,
    isRedispatchedPortaledEvent,
    observePortalSourceAvailability,
    redispatchPortaledEvent,
  } from '@lostgradient/portal/components/portal/portal.utilities.svelte.ts';
  import { setSpeedDialContext } from './speed-dial.context.ts';
  import { waitForSpeedDialExit } from './speed-dial-exit.ts';
  import { fitSpeedDial, revealAction, scrollByWheel } from './speed-dial-fit.ts';
  import {
    createQueuedFocusRestoration,
    getFocusTargetBeforeSpeedDial,
    hasNegativeTabIndex,
    isRenderedCandidate,
    isShowingPopover,
  } from './speed-dial-focus.ts';
  import type { SpeedDialDirection, SpeedDialProps } from './speed-dial.types.ts';
  import '@lostgradient/foundation/components/_scroll-edge-fade.css';
  import './speed-dial.css';

  const actionsId = $props.id();
  const defaultAriaLabel = 'Quick actions';
  let {
    open = $bindable(false),
    direction = 'up',
    hidden = false,
    'aria-label': ariaLabel = defaultAriaLabel,
    trigger,
    children,
    class: customClassName,
    onOpenChange,
    ...rest
  }: SpeedDialProps = $props();

  function setOpen(nextOpen: boolean): void {
    if (open === nextOpen) return;
    open = nextOpen;
    onOpenChange?.(nextOpen);
  }

  let rootElement = $state<HTMLDivElement | null>(null);
  let triggerWrapperElement = $state<HTMLDivElement | null>(null);
  let actionsPortalScopeElement = $state<HTMLDivElement | null>(null);
  let actionsElement = $state<HTMLDivElement | null>(null);
  let spacingProbeElement = $state<HTMLSpanElement | null>(null);
  let spacingVersion = $state(0);
  let sourceSubtreeUnavailable = $state(false);
  let actionsScopeActive = $state(false);
  let retainedPositionStyle = $state('');
  let retainedDirection = $state<SpeedDialDirection | null>(null);
  // True for the actions the server drew, in a native popover the trigger opens with no script
  // (COR-3686), until this script has taken them over: at once when they are closed, and when they
  // close if a person opened them first. The browser places, shows and dismisses them until then.
  let served = $state(true);
  // The browser reports a served trigger's state itself; a written one would contradict it.
  const scripted = typeof document !== 'undefined';
  let wasOpen = untrack(() => open);
  let hasFocusedCurrentOpenSession = false;
  const actionButtons: HTMLButtonElement[] = [];
  const queuedTriggerFocusRestoration = createQueuedFocusRestoration();

  const reducedMotion = useReducedMotion();
  const accessibleLabel = $derived(normalizeAriaLabel(ariaLabel));
  const sideways = $derived(direction === 'left' || direction === 'right');
  // The side the open actions are on, and the style that keeps them to the room there. An `up` or
  // `down` dial chooses again wherever its trigger goes; a `left` or `right` one holds its row's
  // side by `fitSpeedDial`'s rule, and chooses afresh when the window changes size.
  let chosenSide = $state<SpeedDialDirection | null>(null);
  let roomStyle = $state('');
  // Measures the open actions' room again, keeping a sideways dial's side.
  let refit: (() => void) | null = null;
  const placement = $derived.by<Placement>(() => {
    const side = chosenSide ?? direction;
    return side === 'up' ? 'top' : side === 'down' ? 'bottom' : side;
  });

  const actionsPortalScope = createPortalAttachment({
    disabled: () => !actionsScopeActive || hidden || sourceSubtreeUnavailable,
    source: () => getTriggerElement(),
    target: () => getPortalTarget(),
  });
  const actionsPortal = createPortalAttachment({
    disabled: () =>
      !actionsScopeActive || hidden || sourceSubtreeUnavailable || !actionsPortalScopeElement,
    inheritAttributes: false,
    target: () => actionsPortalScopeElement,
  });
  const anchoredActions = createAnchoredOverlay({
    open: () => !served && open && chosenSide !== null,
    anchor: () => getTriggerElement(),
    panel: () => actionsElement,
    placement: () => placement,
    // The side is already chosen. A positioner that flipped it would be answered with another cap,
    // and flip again, on every frame in a dialog that clips.
    fallbackPlacements: () => [],
    offset: () => {
      void spacingVersion;
      return getSpacingOffset();
    },
    widthMode: () => 'none',
  });
  const resolvedDirection = $derived(
    anchoredActions.positionReady
      ? normalizePlacementDirection(anchoredActions.resolvedPlacement)
      : actionsScopeActive && retainedDirection
        ? retainedDirection
        : direction,
  );
  const actionsPositionReady = $derived(
    served ||
      anchoredActions.positionReady ||
      (actionsScopeActive && retainedPositionStyle.length > 0),
  );
  const actionsPositionStyle = $derived(
    anchoredActions.positionReady ? anchoredActions.positionStyle : retainedPositionStyle,
  );
  // The room holds for as long as the actions are out, their exit included. The positioner has to
  // find it there when it first measures them.
  const actionsStyle = $derived(
    [actionsPositionStyle, actionsScopeActive ? roomStyle : ''].filter(Boolean).join(' '),
  );
  const orientation = $derived(
    resolvedDirection === 'left' || resolvedDirection === 'right' ? 'horizontal' : 'vertical',
  );
  // Fades the end of the list that has more past it. A served dial is laid out by the stylesheet
  // alone, and a list turned to another side is measured anew.
  const edgeFade = $derived.by(() => {
    void resolvedDirection;
    return served ? false : scrollEdgeFade(orientation === 'horizontal' ? 'inline' : 'block');
  });
  const inheritedPortalStyle = createInheritedPortalStyle(
    () => getTriggerElement(),
    () => actionsScopeActive && !hidden,
  );

  // Takes over the served actions. Ones a person opened before this script, the `toggle` delivered
  // or still queued, stay as they are, reported open, until they close.
  $effect(() => {
    if (!served) return;
    const panel = untrack(() => actionsElement);
    if (!panel || !isShowingPopover(panel)) {
      served = false;
      return;
    }
    untrack(() => setOpen(true));
    const release = (event: Event): void => {
      if ((event as ToggleEvent).newState !== 'closed') return;
      setOpen(false);
      served = false;
    };
    panel.addEventListener('toggle', release);
    return () => panel.removeEventListener('toggle', release);
  });

  // While the browser still shows them, a close that did not come from it has to reach it. A dial
  // that is hidden keeps its `open`, and loses the popover with the takeover.
  $effect(() => {
    if (!served) return;
    if (hidden) served = false;
    else if (!open && actionsElement && isShowingPopover(actionsElement)) {
      actionsElement.hidePopover();
    }
  });

  $effect(() => {
    if (!spacingProbeElement || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => spacingVersion++);
    observer.observe(spacingProbeElement);
    return () => observer.disconnect();
  });

  $effect(() => {
    const panel = actionsElement;
    if (!open || hidden || !actionsScopeActive || !panel) {
      chosenSide = null;
      return;
    }
    const requested = direction;
    const holdsSide = sideways;
    // Text of another size needs other room.
    void spacingVersion;
    const fit = (held: SpeedDialDirection | null) => {
      const triggerElement = getTriggerElement();
      if (!triggerElement) return;
      const fitted = fitSpeedDial({
        panel,
        trigger: triggerElement,
        layer: getPortalTarget(),
        requested,
        held,
        offset: getSpacingOffset(),
      });
      chosenSide = fitted.direction;
      roomStyle = fitted.style;
    };
    const choose = () => fit(null);
    const follow = () => fit(holdsSide ? chosenSide : null);
    // A dialog that scrolls carries the list along in the dialog's own box, so the positioner writes
    // nothing new while the room changes. The list's own scrolling moves nothing.
    const scrolled = (event: Event) => {
      if (!(event.target instanceof Node) || !panel.contains(event.target)) follow();
    };
    untrack(choose);
    refit = follow;
    window.addEventListener('resize', choose);
    window.addEventListener('scroll', scrolled, { capture: true, passive: true });
    return () => {
      refit = null;
      window.removeEventListener('resize', choose);
      window.removeEventListener('scroll', scrolled, { capture: true });
    };
  });

  // The positioner also follows a trigger that moves with no scroll or resize, as when content
  // above it grows. Its new place has other room.
  $effect(() => {
    void anchoredActions.positionStyle;
    untrack(() => refit?.());
  });

  $effect(() => {
    const panel = actionsElement;
    if (!panel) return;
    // After the engine's own scroll to the button.
    const focused = (event: FocusEvent) => {
      requestAnimationFrame(() => revealAction(panel, event.target));
    };
    panel.addEventListener('focusin', focused);
    return () => panel.removeEventListener('focusin', focused);
  });

  // A new cap or side can leave the focused action out of the list's view.
  $effect(() => {
    const panel = actionsElement;
    if (!panel || !open) return;
    void roomStyle;
    void resolvedDirection;
    const frame = requestAnimationFrame(() => revealAction(panel, document.activeElement));
    return () => cancelAnimationFrame(frame);
  });

  // WebKit alone needs the wheel given to the list, and `GestureEvent` is its own. Elsewhere the
  // engine scrolls the list and holds a gesture on it, which cancelling a turn would give up.
  $effect(() => {
    const panel = actionsElement;
    if (!panel || !open || !('GestureEvent' in window)) return;
    const wheel = (event: WheelEvent) => scrollByWheel(panel, event);
    panel.addEventListener('wheel', wheel, { passive: false });
    return () => panel.removeEventListener('wheel', wheel);
  });

  $effect.pre(() => {
    if (wasOpen && !open) retainCurrentPosition();
    if (!wasOpen && open) queuedTriggerFocusRestoration.invalidate();
    wasOpen = open;
  });

  $effect(() => {
    if (anchoredActions.positionReady) {
      retainedDirection = normalizePlacementDirection(anchoredActions.resolvedPlacement);
      if (anchoredActions.positionStyle.length > 0) {
        retainedPositionStyle = anchoredActions.positionStyle;
      }
    }
  });

  function normalizeAriaLabel(label: string | null | undefined): string {
    const trimmed = label?.trim() ?? '';
    return trimmed.length > 0 ? trimmed : defaultAriaLabel;
  }

  function getTriggerElement(): HTMLElement | null {
    return triggerWrapperElement?.querySelector<HTMLElement>('.cinder-floating-action') ?? null;
  }

  function getPortalTarget(): HTMLElement | null {
    const triggerElement = getTriggerElement();
    if (!triggerElement) return null;
    return findNearestOpenTopLayer(triggerElement);
  }

  function normalizePlacementDirection(value: string): SpeedDialDirection {
    const side = value.split('-')[0];
    if (side === 'top') return 'up';
    if (side === 'bottom') return 'down';
    if (side === 'left' || side === 'right') return side;
    return direction;
  }

  function getSpacingOffset(): number {
    const pixels = spacingProbeElement?.getBoundingClientRect().width;
    return pixels !== undefined && Number.isFinite(pixels) && pixels >= 0 ? pixels : 12;
  }

  function getEnabledActionButtons(): HTMLButtonElement[] {
    const buttons = actionsElement
      ? Array.from(
          actionsElement.querySelectorAll<HTMLButtonElement>('button.cinder-floating-action'),
        )
      : actionButtons;
    return buttons.filter((button) => !button.disabled && isRenderedCandidate(button));
  }

  // A consumer can forward `tabindex="-1"` to a SpeedDialAction to keep it
  // clickable and reachable by arrow keys while excluding it from sequential
  // Tab navigation. Boundary detection (which button ends the Tab sequence in
  // either direction) must use only sequentially tabbable buttons, or a
  // tabindex="-1" first/last action gets treated as the Tab boundary even
  // though native Tab would skip over it.
  function getSequentiallyTabbableActionButtons(): HTMLButtonElement[] {
    return getEnabledActionButtons().filter((button) => !hasNegativeTabIndex(button));
  }

  function getKeyboardNavigationButtons(enabledButtons: HTMLButtonElement[]): HTMLButtonElement[] {
    return resolvedDirection === 'up' || resolvedDirection === 'left'
      ? [...enabledButtons].reverse()
      : enabledButtons;
  }

  function focusTrigger(): void {
    queuedTriggerFocusRestoration.schedule(() => {
      const triggerElement = getTriggerElement();
      if (open || hidden || !triggerElement || isPortalSourceUnavailable(triggerElement)) return;
      triggerElement.focus();
    });
  }

  function retainCurrentPosition(): void {
    // The stylesheet places served actions: there is no position to hold through an exit.
    if (served) return;
    retainedDirection = resolvedDirection;
    const currentPositionStyle =
      actionsPositionStyle ||
      anchoredActions.positionStyle ||
      actionsElement?.getAttribute('style') ||
      '';
    if (currentPositionStyle.length > 0) {
      retainedPositionStyle = currentPositionStyle;
    }
  }

  function close(options: { focusTrigger?: boolean } = {}): void {
    retainCurrentPosition();
    setOpen(false);
    if (options.focusTrigger) focusTrigger();
  }

  function register(button: HTMLButtonElement): void {
    if (actionButtons.includes(button)) return;
    actionButtons.push(button);
  }

  function unregister(button: HTMLButtonElement): void {
    const index = actionButtons.indexOf(button);
    if (index === -1) return;
    actionButtons.splice(index, 1);
  }

  function toggleOpen(): void {
    // Served, the trigger's `popovertarget` does the toggling, and `toggle` reports it.
    if (hidden || served) return;
    if (open) {
      close();
      return;
    }
    queuedTriggerFocusRestoration.invalidate();
    setOpen(true);
  }

  function handleTriggerKeydown(event: KeyboardEvent): void {
    if (hidden) return;

    if (open && event.key === 'Tab' && event.shiftKey) {
      const sequentialButtons = getSequentiallyTabbableActionButtons();
      if (!actionsElement || !actionsPositionReady || actionsElement.hasAttribute('inert')) return;
      const lastButton = sequentialButtons.at(-1);
      if (!lastButton) return;
      event.preventDefault();
      lastButton.focus();
      return;
    }

    if (
      event.key !== 'ArrowUp' &&
      event.key !== 'ArrowDown' &&
      event.key !== 'ArrowLeft' &&
      event.key !== 'ArrowRight'
    ) {
      return;
    }

    event.preventDefault();
    queuedTriggerFocusRestoration.invalidate();
    setOpen(true);
    queueMicrotask(() => getEnabledActionButtons()[0]?.focus());
  }

  // Escape ownership (CIN-428). The local Escape branch (previously here,
  // only reachable while focus was inside the portalled actions panel) is
  // deleted — the escape-stack registration below is the single Escape
  // dispatch path, firing whenever the speed dial is open regardless of
  // focus location.
  function dismissSpeedDial(event?: KeyboardEvent): void {
    event?.preventDefault();
    event?.stopPropagation();
    close({ focusTrigger: true });
  }

  $effect(() => {
    // A consumer can set `hidden` on an already-open dial (or supply
    // `open={true}` together with `hidden={true}`): the control and its
    // actions go `aria-hidden`/`inert` but `open` itself doesn't flip. Gate
    // on `!hidden` too, consistent with the other `hidden`-gated effects
    // above, so this invisible dial doesn't sit on top of the escape stack
    // and swallow Escape meant for whatever overlay is actually visible.
    if (!open || hidden) return;
    const releaseEscape = pushEscapeHandler(dismissSpeedDial);
    return releaseEscape;
  });

  function handleActionsKeydown(event: KeyboardEvent): void {
    const target = event.target instanceof HTMLButtonElement ? event.target : null;
    if (!target) return;

    const enabledButtons = getEnabledActionButtons();
    const tabOrderButtons = enabledButtons.filter((button) => !hasNegativeTabIndex(button));
    const targetIndex = enabledButtons.indexOf(target);
    const firstTabOrderIndex = tabOrderButtons.length
      ? enabledButtons.indexOf(tabOrderButtons[0]!)
      : -1;
    const lastTabOrderIndex = tabOrderButtons.length
      ? enabledButtons.indexOf(tabOrderButtons.at(-1)!)
      : -1;
    if (
      event.key === 'Tab' &&
      event.shiftKey &&
      targetIndex !== -1 &&
      (firstTabOrderIndex === -1 || targetIndex <= firstTabOrderIndex)
    ) {
      const previousTarget = getFocusTargetBeforeSpeedDial({
        rootElement,
        actionsElement,
        focusedAction: target,
      });
      event.preventDefault();
      (previousTarget ?? getTriggerElement())?.focus();
      return;
    }
    if (
      event.key === 'Tab' &&
      !event.shiftKey &&
      targetIndex !== -1 &&
      (lastTabOrderIndex === -1 || targetIndex >= lastTabOrderIndex)
    ) {
      event.preventDefault();
      getTriggerElement()?.focus();
      return;
    }

    const keyboardButtons = getKeyboardNavigationButtons(enabledButtons);
    const currentIndex = keyboardButtons.indexOf(target);
    if (currentIndex === -1) return;

    const nextIndex = handleRovingKeydown(event, currentIndex, keyboardButtons.length, {
      horizontal: orientation === 'horizontal',
      vertical: orientation === 'vertical',
    });
    if (nextIndex === null) return;

    event.preventDefault();
    keyboardButtons[nextIndex]?.focus();
  }

  function bridgePortaledEvent(event: Event): void {
    // Served actions have not moved, so their events already bubble through the root.
    if (served || isRedispatchedPortaledEvent(event)) return;
    redispatchPortaledEvent(event, rootElement);
  }

  function handlePortaledActionsKeydown(event: KeyboardEvent): void {
    if (isRedispatchedPortaledEvent(event)) return;
    if (!event.defaultPrevented) {
      handleActionsKeydown(event);
    }
    bridgePortaledEvent(event);
  }

  function bridgePortaledInteraction(event: Event): void {
    if (isRedispatchedPortaledEvent(event)) return;
    bridgePortaledEvent(event);
  }

  function handleDocumentClick(event: MouseEvent): void {
    if (!open) return;
    // This runs in the capture phase (see the `<svelte:document>` below), before any handler
    // re-renders. A trigger whose glyph swaps on open (plus to close) is re-rendered between its
    // own click handler and a bubbling document listener, so by then the clicked node is detached
    // and `contains` would read the click as outside and close the dial it just opened.
    if (rootElement?.contains(event.target as Node)) return;
    if (actionsElement?.contains(event.target as Node)) return;
    close({
      focusTrigger:
        (rootElement?.contains(document.activeElement) ?? false) ||
        (actionsElement?.contains(document.activeElement) ?? false),
    });
  }

  $effect(() => {
    if (!open || hidden) {
      hasFocusedCurrentOpenSession = false;
      return;
    }
    if (!anchoredActions.positionReady || hasFocusedCurrentOpenSession) return;
    hasFocusedCurrentOpenSession = true;
    queueMicrotask(() => getEnabledActionButtons()[0]?.focus());
  });

  $effect(() => {
    const panel = actionsElement;
    const sourceUnavailable = hidden || sourceSubtreeUnavailable;

    if (open && !sourceUnavailable && !served) {
      actionsScopeActive = true;
      return;
    }

    if (sourceUnavailable) {
      actionsScopeActive = false;
      retainedPositionStyle = '';
      retainedDirection = null;
      return;
    }

    if (!untrack(() => actionsScopeActive)) return;

    if (retainedPositionStyle.length === 0) {
      actionsScopeActive = false;
      retainedDirection = null;
      return;
    }

    if (reducedMotion.current) {
      actionsScopeActive = false;
      retainedPositionStyle = '';
      retainedDirection = null;
      return;
    }

    const exitingActions = panel
      ? Array.from(panel.querySelectorAll<HTMLElement>('.cinder-speed-dial-action'))
      : [];
    if (exitingActions.length === 0) {
      actionsScopeActive = false;
      retainedPositionStyle = '';
      retainedDirection = null;
      return;
    }

    return waitForSpeedDialExit(exitingActions, reducedMotion.current, () => {
      if (open) return;
      actionsScopeActive = false;
      retainedPositionStyle = '';
      retainedDirection = null;
    });
  });

  $effect(() => {
    const source = getTriggerElement() ?? rootElement;
    return observePortalSourceAvailability(source, (unavailable) => {
      sourceSubtreeUnavailable = unavailable;
      if (unavailable && open) {
        close({ focusTrigger: true });
      }
    });
  });

  setSpeedDialContext({
    get isOpen() {
      return open;
    },
    get direction() {
      return direction;
    },
    close,
    focusTrigger,
    register,
    unregister,
  });
</script>

<svelte:document onclickcapture={handleDocumentClick} />

<div
  {...rest}
  bind:this={rootElement}
  hidden={hidden ? true : undefined}
  role="group"
  aria-label={accessibleLabel}
  aria-owns={open && !hidden ? actionsId : undefined}
  aria-hidden={hidden ? 'true' : undefined}
  inert={hidden ? true : undefined}
  class={classNames('cinder-speed-dial', customClassName)}
  data-cinder-open={open ? '' : undefined}
  data-cinder-direction={direction}
  data-cinder-hidden={hidden ? 'true' : undefined}
>
  <div
    bind:this={actionsPortalScopeElement}
    {@attach actionsPortalScope}
    class={classNames('cinder-speed-dial__portal-scope', 'cinder-speed-dial', customClassName)}
    style={`display: contents;${inheritedPortalStyle.style}`}
  ></div>
  <div
    bind:this={actionsElement}
    {@attach actionsPortal}
    {@attach edgeFade}
    id={actionsId}
    role="toolbar"
    aria-label="Actions"
    aria-orientation={orientation}
    class="cinder-speed-dial__actions"
    data-cinder-open={open ? '' : undefined}
    data-cinder-direction={resolvedDirection}
    data-cinder-position-ready={actionsPositionReady || undefined}
    data-cinder-closing={!open && actionsScopeActive ? '' : undefined}
    popover={served ? 'auto' : undefined}
    data-cinder-served={served ? '' : undefined}
    style={served ? `position-anchor: --${actionsId};` : actionsStyle}
    aria-hidden={hidden ||
    (!served &&
      ((!open && actionsScopeActive) ||
        sourceSubtreeUnavailable ||
        (open && !actionsPositionReady)))
      ? 'true'
      : undefined}
    inert={hidden || (!served && (!open || sourceSubtreeUnavailable || !actionsPositionReady))
      ? true
      : undefined}
    tabindex="-1"
    onclick={bridgePortaledEvent}
    onkeydown={handlePortaledActionsKeydown}
    onfocusin={bridgePortaledInteraction}
    onfocusout={bridgePortaledInteraction}
    onpointerdown={bridgePortaledInteraction}
    onpointerup={bridgePortaledInteraction}
    onmousedown={bridgePortaledInteraction}
    onmouseup={bridgePortaledInteraction}
    oninput={bridgePortaledInteraction}
    onchange={bridgePortaledInteraction}
  >
    <span
      bind:this={spacingProbeElement}
      class="cinder-speed-dial__spacing-probe"
      aria-hidden="true"
    ></span>
    {@render children?.()}
  </div>

  <div
    bind:this={triggerWrapperElement}
    class="cinder-speed-dial__trigger"
    style={served ? `anchor-name: --${actionsId};` : undefined}
  >
    <FloatingAction
      aria-label={accessibleLabel}
      aria-expanded={scripted ? (open ? 'true' : 'false') : undefined}
      aria-controls={actionsId}
      popovertarget={served && !hidden ? actionsId : undefined}
      disabled={hidden}
      tabindex={hidden ? -1 : undefined}
      onclick={toggleOpen}
      onkeydown={handleTriggerKeydown}
    >
      {@render trigger?.()}
    </FloatingAction>
  </div>
</div>
