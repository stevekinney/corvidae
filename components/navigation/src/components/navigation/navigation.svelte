<script lang="ts" module>
  export type {
    NavigationLabelVisibility,
    NavigationItemsContext,
    NavigationMenuTogglePlacement,
    NavigationPlacement,
    NavigationProps,
    NavigationToggleAttributes,
    NavigationVariant,
  } from './navigation.types.ts';
</script>

<script lang="ts">
  import type { Placement } from '@floating-ui/dom';
  import type { NavigationProps, NavigationVariant } from './navigation.types.ts';
  import type { SequentialFocusTarget } from '@lostgradient/foundation/utilities/composed-tree.ts';
  import { flushSync, onDestroy, untrack } from 'svelte';
  import { BROWSER as browser } from 'esm-env';
  import { createAnchoredOverlay } from '@lostgradient/foundation/_internal/anchored-overlay.svelte.ts';
  import { createAnchoredOverlayExitState } from '@lostgradient/foundation/_internal/anchored-overlay-exit.svelte.ts';
  import { trackDockedBar } from '@lostgradient/foundation/_internal/docked-bar-height.ts';
  import { pushEscapeHandler } from '@lostgradient/foundation/_internal/overlay.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import {
    getSequentialFocusTargets,
    getTabIndexValue,
  } from '@lostgradient/foundation/utilities/focus.ts';
  import { useReducedMotion } from '@lostgradient/foundation/utilities/use-reduced-motion.svelte.ts';
  import {
    closestAcrossShadow,
    getShadowHost,
    observePortalSourceAvailability,
  } from '@lostgradient/portal/components/portal/portal.utilities.svelte.ts';
  import {
    findFirstBrandFocusTargetAfterToggle,
    findFocusTargetAfterNavigationItems,
    findFocusTargetBeforeNavigationItems,
    getNavigationBrandFocusTargets,
  } from './navigation-focus.ts';
  import '@lostgradient/foundation/components/_floating-surface.css';
  import '@lostgradient/foundation/components/_row-item.css';
  import './navigation.css';

  const COLLAPSIBLE_MAX_WIDTH_REM = 47.99;
  const FALLBACK_ROOT_FONT_SIZE_PX = 16;
  const HAIRLINE_PX = 1;
  const regionId = $props.id();

  let {
    class: className,
    placement = 'top',
    labelsVisible = 'always',
    divided = true,
    menuTogglePlacement = 'after-brand',
    overflow = 'nowrap',
    brand,
    items,
    actions,
    menuToggle,
    mobileMenuOpen = $bindable(false),
    onMobileMenuOpenChange,
    label = 'Main navigation',
    // Strip these from rest so they cannot collide with internal attributes.
    'aria-label': _ariaLabel,
    'data-collapsible': _dataCollapsible,
    'data-cinder-placement': _dataCinderPlacement,
    'data-cinder-label-visibility': _dataCinderLabelVisibility,
    'data-cinder-divided': _dataCinderDivided,
    'data-cinder-menu-toggle-placement': _dataCinderMenuTogglePlacement,
    'data-cinder-overflow': _dataCinderOverflow,
    onclick: consumerOnClick,
    onkeydown: consumerOnKeyDown,
    style: consumerStyle,
    ...rest
  }: NavigationProps = $props();

  // The stylesheet places the open menu against its own bar before any script runs.
  const anchorName = `--cinder-navigation-${regionId}`;

  function setMobileMenuOpen(nextOpen: boolean): void {
    if (mobileMenuOpen === nextOpen) return;
    mobileMenuOpen = nextOpen;
    onMobileMenuOpenChange?.(nextOpen);
  }

  const navigationItemSelector = '[data-cinder-navigation-item]';

  const isCollapsible = $derived(placement === 'top' && menuToggle !== undefined);
  let isMobileLayout = $state(false);
  // False until the bar has been measured, so a menu opened before hydration is not closed first.
  let layoutMeasured = $state(false);

  // Stores the toggle element for focus return after Escape-close.
  let navigationElement: HTMLElement | null = null;
  let toggleElement: HTMLElement | null = null;
  let pendingTabFocus = $state(false);
  let pendingTabFocusTarget = $state<SequentialFocusTarget | null>(null);
  let itemsRegionElement: HTMLDivElement | null = null;
  let sourceSubtreeUnavailable = $state(false);
  const mobilePanelOpen = $derived(isMobileLayout && mobileMenuOpen && !sourceSubtreeUnavailable);
  const reducedMotion = useReducedMotion();
  // Shared anchored-overlay exit-transition lifecycle (OVERLAY-POLICY.md §
  // "Transition lifecycle"). The panel never unmounts, so `renderPanel`/
  // `isClosing` drive `data-cinder-visible`/`data-cinder-closing` instead of
  // an `{#if}` gate — this replaces the previous `[data-open='false']`
  // instant `visibility: hidden`, which hid the exit transition entirely.
  const exitState = createAnchoredOverlayExitState({
    getOpen: () => mobilePanelOpen,
    getPanelElement: () => itemsRegionElement,
    getReducedMotion: () => reducedMotion.current,
  });
  const anchoredItems = createAnchoredOverlay({
    // Gated on `exitState.renderPanel`, not `exitState.isClosing`: `$effect`s
    // (where `exitState.sync()` runs, and where `isClosing` actually flips
    // true) fire after a render has already committed. On every collapsed-
    // panel close, `mobilePanelOpen` becomes `false` in THIS render, one
    // tick before `exitState.sync()` ever runs — so `isClosing` still reads
    // its pre-close (false) value here, and `createAnchoredOverlay` would
    // briefly take its closed path, clearing the fixed coordinates and
    // match-anchor width. Because `data-cinder-visible` and the open popover
    // already retain the panel, it would visibly jump/reflow until Floating
    // UI asynchronously repositions it again. `renderPanel` doesn't have
    // this lag.
    //
    // `open()` is `isMobileLayout && exitState.renderPanel`, not
    // `mobilePanelOpen || exitState.renderPanel`: this callback runs inside
    // `createAnchoredOverlay`'s own positioning `$effect`, so reading the
    // raw `mobilePanelOpen` prop here — even behind an `||` whose overall
    // result doesn't change — still subscribes that effect to
    // `mobilePanelOpen` as a fine-grained dependency, causing it to briefly
    // tear down/rebuild on every ordinary close. `renderPanel` alone is
    // stable throughout the open session — see Popover's `anchoredOverlay`
    // for the fuller explanation of this same fix (CIN-376 round 12).
    //
    // `isMobileLayout` IS explicitly read here, unlike `mobilePanelOpen`:
    // it's a deliberate, coarse-grained dependency (it only changes on a
    // breakpoint crossing, not on every open/close), and reading it here is
    // exactly what makes a breakpoint change torn down immediately. Without
    // it, resizing to desktop mid-close would leave `renderPanel` still
    // true (the exit transition hasn't finished), so this callback would
    // keep returning `true` and `anchoredItems.positionStyle` would keep
    // applying viewport-fixed mobile coordinates to what is now supposed to
    // be an inline desktop nav. Positioning must tear down in that same
    // step, not lag behind on `renderPanel` alone.
    //
    // `!sourceSubtreeUnavailable` is read for the same reason: an ancestor
    // that becomes `inert`/`aria-hidden`/disabled closes the menu, and the
    // panel must not keep viewport coordinates through its exit.
    open: () => isMobileLayout && exitState.renderPanel && !sourceSubtreeUnavailable,
    anchor: () => navigationElement,
    panel: () => itemsRegionElement,
    placement: () => 'bottom-start' as Placement,
    offset: () => 0,
    // No inset at the screen's sides, so the panel keeps the bar's own edges as the stylesheet
    // does. Below it stays `--cinder-space-2`, half a root `em`, less the hairline the stylesheet
    // lifts the panel by.
    shiftPadding: () => ({ bottom: getRootFontSizePx() / 2 - HAIRLINE_PX }),
    widthMode: () => 'match-anchor',
    size: () => true,
    sizeMaxBlockSize: () => 'min(28rem, calc(100vh - var(--cinder-space-4)))',
    // The open panel is a popover in the top layer, placed against the viewport even in a dialog.
    strategy: () => 'fixed',
  });

  // Gated on `mobileMenuOpen || exitState.renderPanel` (not `mobileMenuOpen`
  // alone) for the same reason as the `cinder-_floating-surface` class below:
  // `mobileMenuOpen` flips false the instant close begins, and resolving
  // `variant` to 'horizontal' at that exact moment would strip the mobile
  // item styling out from under the panel while it's still retained and
  // visibly playing its exit transition.
  const variant: NavigationVariant = $derived(
    placement === 'bottom'
      ? 'mobile'
      : isCollapsible && isMobileLayout && (mobileMenuOpen || exitState.renderPanel)
        ? 'mobile'
        : 'horizontal',
  );

  $effect(() => {
    exitState.sync();
  });

  onDestroy(() => {
    exitState.destroy();
  });

  // A bottom bar is tracked as a docked action bar is, so a toast sits above it, and above a bar
  // stacked on it, rather than over its tabs (docked-bar-height.ts). A top bar is not tracked.
  function publishBottomBarHeight(bar: HTMLElement): (() => void) | undefined {
    return placement === 'bottom' ? trackDockedBar(bar) : undefined;
  }

  /** Whether the items region is showing as an open popover, however it was opened. */
  function isPanelShown(): boolean {
    try {
      return itemsRegionElement?.matches(':popover-open') ?? false;
    } catch {
      return false;
    }
  }

  // A browser without popovers draws the links in line (the stylesheet's `@supports not` block), so
  // the bar there never takes its collapsed layout.
  function lacksPopover(): boolean {
    return typeof CSS !== 'undefined' && !CSS.supports('selector(:popover-open)');
  }

  // The open menu is a native popover in the top layer. It stays shown through the exit transition,
  // and leaves the top layer when that finishes or when the bar stops being collapsed.
  $effect(() => {
    const panel = itemsRegionElement;
    if (!isCollapsible || !layoutMeasured || typeof panel?.showPopover !== 'function') return;
    if (mobilePanelOpen) {
      if (!isPanelShown()) panel.showPopover();
      return;
    }
    if (isMobileLayout && exitState.renderPanel) return;
    if (isPanelShown()) panel.hidePopover();
  });

  // WebKit's `showModal()` closes an open popover without a `toggle` event, so a dialog opening
  // is watched for while the menu is open.
  $effect(() => {
    if (!mobilePanelOpen || typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver((records) => {
      const dialogChanged = records.some((record) => record.target instanceof HTMLDialogElement);
      if (dialogChanged && !isPanelShown()) setMobileMenuOpen(false);
    });
    observer.observe(document, { subtree: true, attributes: true, attributeFilter: ['open'] });
    return () => observer.disconnect();
  });

  // The browser opens and closes a popover itself (the toggle before hydration, a press outside,
  // a close request), and the menu's state follows it.
  function handlePopoverToggle(event: ToggleEvent): void {
    if (event.target !== itemsRegionElement || !isMobileLayout) return;
    if (event.newState === 'closed' && !isPanelShown()) setMobileMenuOpen(false);
    else if (event.newState === 'open' && !exitState.renderPanel && isPanelShown()) {
      setMobileMenuOpen(true);
    }
  }

  $effect(() => {
    if (!mobileMenuOpen || !isMobileLayout) {
      pendingTabFocus = false;
      pendingTabFocusTarget = null;
    }
    if (!pendingTabFocus || !anchoredItems.positionReady) return;
    pendingTabFocus = false;
    const pendingTarget = pendingTabFocusTarget;
    pendingTabFocusTarget = null;
    queueMicrotask(() => {
      const target =
        pendingTarget ?? getToggleTabTarget(toggleElement) ?? getFocusTargetAfterItems();
      target?.focus();
    });
  });

  $effect(() => {
    if (!isCollapsible) return;

    return observePortalSourceAvailability(navigationElement, (unavailable) => {
      sourceSubtreeUnavailable = unavailable;
      // The first report arrives while this effect runs, so the menu's own state stays untracked:
      // otherwise every open and close would rebuild the observer.
      if (unavailable) untrack(() => setMobileMenuOpen(false));
    });
  });

  function getRootFontSizePx(): number {
    if (typeof window === 'undefined') return FALLBACK_ROOT_FONT_SIZE_PX;

    const rootFontSize = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    return Number.isFinite(rootFontSize) && rootFontSize > 0
      ? rootFontSize
      : FALLBACK_ROOT_FONT_SIZE_PX;
  }

  function getCollapsibleMaxWidthPx(): number {
    return COLLAPSIBLE_MAX_WIDTH_REM * getRootFontSizePx();
  }

  let adoptedEarlyOpen = false;
  // True while the open menu is one the browser opened before hydration.
  let openSinceBeforeHydration = $state(false);

  $effect(() => {
    if (!mobileMenuOpen) openSinceBeforeHydration = false;
  });

  function updateMobileLayout(width: number): void {
    if (!Number.isFinite(width) || width <= 0) {
      return;
    }
    const collapsed = width <= getCollapsibleMaxWidthPx() && !lacksPopover();
    // A menu the browser opened before hydration stays open: the state adopts it on the first
    // measurement, before anything can render the panel as closed.
    if (!adoptedEarlyOpen) {
      adoptedEarlyOpen = true;
      if (collapsed && isPanelShown()) {
        openSinceBeforeHydration = true;
        untrack(() => setMobileMenuOpen(true));
      }
    }
    isMobileLayout = collapsed;
    layoutMeasured = true;
  }

  $effect(() => {
    if (!isCollapsible || !navigationElement) {
      isMobileLayout = false;
      return;
    }

    if (typeof ResizeObserver === 'undefined') {
      // Fallback: use border-box width if ResizeObserver unavailable
      const initialWidth = navigationElement.getBoundingClientRect().width;
      updateMobileLayout(initialWidth);
      const handleResize = () =>
        updateMobileLayout(navigationElement?.getBoundingClientRect().width ?? 0);
      window.addEventListener('resize', handleResize);
      return () => window.removeEventListener('resize', handleResize);
    }

    // Use ResizeObserver to track content-box width, which aligns with CSS container queries.
    // Don't read initial width synchronously; let observer fire immediately on observe().
    let hasInitialMeasurement = false;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) {
        return;
      }
      updateMobileLayout(entry.contentRect.width);
      hasInitialMeasurement = true;
    });

    observer.observe(navigationElement);

    // If observer doesn't fire synchronously (edge case), set a fallback after a microtask.
    // In modern browsers, observe() triggers callback synchronously on the same tick.
    if (!hasInitialMeasurement) {
      void Promise.resolve().then(() => {
        if (!hasInitialMeasurement) {
          // Fallback: measure once more using contentRect-like calculation
          const rect = navigationElement?.getBoundingClientRect();
          const styles = navigationElement ? getComputedStyle(navigationElement) : null;
          if (rect && styles) {
            const paddingLeft = Number.parseFloat(styles.paddingLeft) || 0;
            const paddingRight = Number.parseFloat(styles.paddingRight) || 0;
            const contentWidth = rect.width - paddingLeft - paddingRight;
            updateMobileLayout(contentWidth);
            hasInitialMeasurement = true;
          }
        }
        return undefined;
      });
    }

    return () => {
      observer.disconnect();
    };
  });

  function handleToggle(event: MouseEvent): void {
    // The script owns opening and closing from here, so the toggle's own `popovertarget` action,
    // which would show or hide the popover a second time and skip the exit motion, is cancelled.
    event.preventDefault();
    toggleElement = event.currentTarget as HTMLElement | null;
    setMobileMenuOpen(!mobileMenuOpen);
  }

  function handleToggleKeyDown(event: KeyboardEvent): void {
    if (event.key !== 'Tab' || event.shiftKey || !isMobileLayout || !mobileMenuOpen) return;
    const toggle = event.currentTarget as HTMLElement | null;
    if (!anchoredItems.positionReady) {
      pendingTabFocus = true;
      pendingTabFocusTarget =
        menuTogglePlacement === 'before-brand'
          ? findFirstBrandFocusTargetAfterToggle(navigationElement, toggle)
          : null;
      event.preventDefault();
      return;
    }
    // The same fallback the pending path above takes once the panel is positioned: with no
    // focusable navigation item, Tab moves on to what follows the items (the actions).
    const target = getToggleTabTarget(toggle) ?? getFocusTargetAfterItems();
    if (!target) return;
    event.preventDefault();
    target.focus();
  }

  function getNavigationItems(): HTMLElement[] {
    if (!itemsRegionElement) return [];

    return Array.from(itemsRegionElement.querySelectorAll<HTMLElement>(navigationItemSelector));
  }

  function getSequentialNavigationItems(): HTMLElement[] {
    // Navigation items are always rendered as HTML elements (never SVG), but
    // `getSequentialFocusTargets` returns the wider `SequentialFocusTarget`
    // union since brand targets can be SVG. Narrow with `instanceof` so the
    // return type matches every downstream consumer of navigation items.
    return getSequentialFocusTargets(itemsRegionElement).filter(
      (item): item is HTMLElement =>
        item instanceof HTMLElement &&
        item.matches(navigationItemSelector) &&
        isEnabledNavigationItem(item),
    );
  }

  function getToggleTabTarget(toggle: HTMLElement | null): SequentialFocusTarget | null {
    const brandTarget =
      menuTogglePlacement === 'before-brand'
        ? findFirstBrandFocusTargetAfterToggle(navigationElement, toggle)
        : null;
    if (brandTarget) return brandTarget;

    const navigationItems = getSequentialNavigationItems();
    const toggleTabIndex = toggle ? getTabIndexValue(toggle) : 0;
    if (toggleTabIndex > 0) {
      // A positive-tabindex toggle has already passed every lower-or-equal
      // positive-tabindex item in native order, so the fallback must filter
      // for a same/higher positive item (or the first zero-tier item)
      // instead of naively taking the globally-first (lowest positive) item.
      //
      // This intentionally does NOT match `findSequentialEntryTarget`'s
      // "return null rather than fall back to zero tier" rule: that rule
      // exists for callers with a further, reachable fallback to defer to
      // (a following composed-scope search, a menu toggle in the normal
      // light DOM). Tab pressed on the toggle should land in the open menu,
      // so landing on the first zero-tier item is the better outcome even
      // though, in principle, a higher positive tier could theoretically
      // exist elsewhere on the page.
      return (
        navigationItems.find((item) => getTabIndexValue(item) >= toggleTabIndex) ??
        navigationItems.find((item) => getTabIndexValue(item) === 0) ??
        null
      );
    }

    // A zero/default-tabindex toggle sits in native order's zero tier, which
    // forward Tab only reaches after every positive-tabindex stop. `items`
    // is sorted positives-first, so its globally-first entry can be a
    // positive-tabindex item the toggle has already passed; filter for the
    // first zero-tier item instead of naively taking items[0].
    return navigationItems.find((item) => getTabIndexValue(item) === 0) ?? null;
  }

  function bridgeBrandTabToPanel(event: KeyboardEvent): boolean {
    if (
      event.key !== 'Tab' ||
      event.shiftKey ||
      menuTogglePlacement !== 'before-brand' ||
      !isMobileLayout ||
      !mobileMenuOpen ||
      !anchoredItems.positionReady
    ) {
      return false;
    }

    // A keydown listener on the outer `<nav>` observes `event.target`
    // retargeted to the shadow host when the real origin lives inside an
    // open shadow root (for example, a brand logo that exposes its last
    // tabbable control from its own shadow DOM). `composedPath()[0]` is the
    // actual originating node regardless of shadow retargeting.
    const composedTarget = event.composedPath()[0];
    if (!(composedTarget instanceof HTMLElement || composedTarget instanceof SVGElement)) {
      return false;
    }

    const brandTargets = getNavigationBrandFocusTargets(navigationElement);
    if (composedTarget !== brandTargets.at(-1)) return false;

    // A brand containing only positive-tabindex controls has not yet
    // reached the menu toggle's own zero/default tier — positive tiers
    // always precede the zero/default tier regardless of DOM position, so
    // if the toggle is still tier-wise "after" `composedTarget`, native Tab
    // must land there next (the toggle is a normal control, so leaving
    // `preventDefault()` uncalled lets the browser find it on its own).
    // Only bridge straight into the panel once nothing
    // in the navigation bar's own light DOM — including the toggle — still
    // lies ahead of `composedTarget`.
    const menuToggleTarget = getSequentialFocusTargets(
      navigationElement?.querySelector('.cinder-navigation__menu-toggle') ?? null,
    )[0];
    const toggleStillAhead =
      menuToggleTarget !== undefined &&
      getSequentialFocusTargets(navigationElement, {
        relativeTo: composedTarget,
        direction: 'after',
      }).includes(menuToggleTarget);
    if (toggleStillAhead) return false;

    const firstItem = getSequentialNavigationItems()[0];
    if (!firstItem) return false;

    event.preventDefault();
    firstItem.focus();
    return true;
  }

  function isEnabledNavigationItem(item: HTMLElement): boolean {
    if (item.getAttribute('aria-disabled') === 'true' || item.matches(':disabled')) return false;
    if (item.hidden || closestAcrossShadow(item, '[hidden], [inert], [aria-hidden="true"]'))
      return false;
    if (typeof getComputedStyle === 'function') {
      let current: HTMLElement | null = item;
      while (current) {
        const style = getComputedStyle(current);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        current = current.parentElement ?? getShadowHost(current);
      }
    }
    return true;
  }

  function getEventNavigationItem(event: Event): HTMLElement | null {
    if (!(event.target instanceof Element) || !itemsRegionElement) return null;

    const navigationItem = event.target.closest<HTMLElement>(navigationItemSelector);
    if (!navigationItem || !itemsRegionElement.contains(navigationItem)) return null;

    return navigationItem;
  }

  function isModifiedClick(event: MouseEvent): boolean {
    return event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
  }

  function opensOutsideCurrentPage(item: HTMLElement): boolean {
    if (!(item instanceof HTMLAnchorElement)) return false;

    const target = item.getAttribute('target');
    return (
      item.hasAttribute('download') ||
      (target !== null && target.trim() !== '' && target.trim().toLowerCase() !== '_self')
    );
  }

  function canCloseAfterItemActivation(item: HTMLElement, event: MouseEvent): boolean {
    return (
      isCollapsible &&
      isMobileLayout &&
      mobileMenuOpen &&
      isEnabledNavigationItem(item) &&
      !isModifiedClick(event) &&
      !opensOutsideCurrentPage(item)
    );
  }

  function moveFocusBeforeClosingItemsRegion(): void {
    if (!browser || !itemsRegionElement) return;

    const activeElement = document.activeElement;
    if (activeElement instanceof Element && itemsRegionElement.contains(activeElement)) {
      // Closing changes the items snippet from mobile to horizontal and hides
      // the panel. Restore focus after that update so the browser cannot
      // discard the focus request with the old subtree.
      queueMicrotask(focusMenuToggle);
    }
  }

  function focusMenuToggle(): void {
    const focusTarget = findFocusTargetBeforeNavigationItems(
      navigationElement,
      toggleElement,
      false,
    );
    focusTarget?.focus();
  }

  // Escape ownership (CIN-428). The escape-stack registration is the single
  // Escape dispatch path, firing whenever the mobile panel is open
  // regardless of focus location — so a dispatch that originates outside the
  // bar's own DOM tree (`pressing Escape outside the navbar still closes the
  // mobile menu`) still closes it, swallowing the key uniformly like every
  // other escape-stack overlay.
  //
  // Escape dispatched *inside* the bar's tree is different: this handler
  // runs at the window capture phase, which is necessarily reached before
  // the event arrives at its actual target — before a nested control (a
  // search field, a disclosure) or the consumer's own composed `<nav
  // onkeydown>` ever sees it. Closing unconditionally here would make it
  // impossible for either to call `preventDefault()` and cancel the close,
  // contradicting the cooperative Escape contract in
  // navigation.a11y.md's "Cooperative Escape semantics" section. So for
  // an in-tree target, stash the event and let it keep propagating — the
  // decision happens in `handleKeyDown` below (the bar's own bubble-phase
  // listener on `<nav>`), which runs *after* the target's own handler and
  // the composed consumer handler, once `event.defaultPrevented` reflects
  // their answer. Identity comparison against `pendingEscapeEvent` makes a
  // stale stash harmless (it's only ever consulted for the exact event that
  // set it).
  let pendingEscapeEvent: KeyboardEvent | null = null;

  function closeMobilePanel(event?: KeyboardEvent): void {
    event?.preventDefault();
    // Once the panel actually accepts the dismissal — whether immediately,
    // for a dispatch outside the bar's tree, or after the deferred in-tree
    // decision in `handleKeyDown` below — stop the key from leaking past
    // here to unrelated ancestor keydown handlers (review findings from
    // both Copilot and Codex). This still preserves the cooperative path
    // above: propagation is only cut off once the close is decided, never
    // before a nested control or the composed consumer handler got a look.
    event?.stopPropagation();
    setMobileMenuOpen(false);
    focusMenuToggle();
  }

  function dismissMobilePanel(event?: KeyboardEvent): false | void {
    const target = event?.target;
    // The open panel stays inside `<nav>` (a popover moves to the top layer, not in the DOM), so
    // one containment check recognizes a key pressed anywhere in the bar.
    if (event && target instanceof Node && navigationElement?.contains(target)) {
      pendingEscapeEvent = event;
      // Undecided until the bar hears the key, so the stack must not claim it.
      return false;
    }
    closeMobilePanel(event);
  }

  $effect(() => {
    if (!isCollapsible || !mobilePanelOpen) return;
    const releaseEscape = pushEscapeHandler(dismissMobilePanel);
    return releaseEscape;
  });

  function getFocusTargetBeforeItems(
    navigationItem: HTMLElement | null = null,
  ): SequentialFocusTarget | null {
    return findFocusTargetBeforeNavigationItems(
      navigationElement,
      toggleElement,
      menuTogglePlacement === 'before-brand',
      navigationItem,
    );
  }

  function getFocusTargetAfterItems(
    navigationItem: HTMLElement | null = null,
  ): SequentialFocusTarget | null {
    return findFocusTargetAfterNavigationItems(
      navigationElement,
      itemsRegionElement,
      navigationItem,
    );
  }

  function bridgePanelTab(event: KeyboardEvent, navigationItem: HTMLElement): boolean {
    if (!anchoredItems.positionReady) return false;

    const sequentialItems = getSequentialFocusTargets(itemsRegionElement);
    const navigationItems = getNavigationItems();
    // Evaluate `isEnabledNavigationItem` at most once per navigation item —
    // each call walks the item's full ancestor chain calling
    // `getComputedStyle` — and derive both the `getSequentialNavigationItems`-
    // equivalent list and `logicalEnabledItems` from the same memoizing
    // accessor instead of invoking it again for each list. `sequentialItems`
    // (a composed-tree walk) and `navigationItems` (a light-DOM query) are
    // not guaranteed to be the same set, so this memoizes lazily by item
    // identity rather than pre-seeding from `navigationItems` and betting on
    // it containing every item `sequentialItems` can produce.
    const isItemEnabled = new Map<HTMLElement, boolean>();
    const resolveItemEnabled = (item: HTMLElement): boolean => {
      const memoized = isItemEnabled.get(item);
      if (memoized !== undefined) return memoized;

      const enabled = isEnabledNavigationItem(item);
      isItemEnabled.set(item, enabled);
      return enabled;
    };
    const enabledItems = sequentialItems.filter(
      (item): item is HTMLElement =>
        item instanceof HTMLElement &&
        item.matches(navigationItemSelector) &&
        resolveItemEnabled(item),
    );
    const logicalEnabledItems = navigationItems.filter((item) => resolveItemEnabled(item));
    const isSequentialTarget = sequentialItems.includes(navigationItem);
    const hasSequentialTargetBefore = sequentialItems.some((target) =>
      Boolean(target.compareDocumentPosition(navigationItem) & Node.DOCUMENT_POSITION_FOLLOWING),
    );
    const hasSequentialTargetAfter = sequentialItems.some((target) =>
      Boolean(navigationItem.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING),
    );
    if (enabledItems.length === 0 && logicalEnabledItems.length === 0) return false;

    if (
      event.shiftKey &&
      (navigationItem === sequentialItems[0] ||
        (!isSequentialTarget &&
          !hasSequentialTargetBefore &&
          (navigationItem === enabledItems[0] || navigationItem === logicalEnabledItems[0])))
    ) {
      const previousTarget = getFocusTargetBeforeItems(navigationItem);
      if (!previousTarget) return false;
      event.preventDefault();
      previousTarget.focus();
      return true;
    }

    if (
      !event.shiftKey &&
      (navigationItem === sequentialItems.at(-1) ||
        (!isSequentialTarget &&
          !hasSequentialTargetAfter &&
          (navigationItem === enabledItems.at(-1) ||
            navigationItem === logicalEnabledItems.at(-1))))
    ) {
      const nextTarget = getFocusTargetAfterItems(navigationItem);
      if (!nextTarget) return false;
      event.preventDefault();
      nextTarget.focus();
      return true;
    }

    return false;
  }

  function handleClick(event: MouseEvent): void {
    if (consumerOnClick) {
      const consumerEvent = withNavigationCurrentTarget(event);
      (consumerOnClick as (this: HTMLElement | null, e: MouseEvent) => void).call(
        navigationElement,
        consumerEvent,
      );
    }
    if (event.defaultPrevented) return;

    const navigationItem = getEventNavigationItem(event);
    if (!navigationItem || !canCloseAfterItemActivation(navigationItem, event)) return;

    moveFocusBeforeClosingItemsRegion();
    setMobileMenuOpen(false);
  }

  function focusAdjacentNavigationItem(currentItem: HTMLElement, direction: -1 | 1): void {
    const navigationItems = getNavigationItems();
    if (navigationItems.length === 0) return;

    const currentIndex = navigationItems.indexOf(currentItem);
    if (currentIndex === -1) return;

    for (let step = 1; step < navigationItems.length; step++) {
      const nextIndex =
        (currentIndex + direction * step + navigationItems.length) % navigationItems.length;
      const nextItem = navigationItems[nextIndex];
      if (nextItem && isEnabledNavigationItem(nextItem)) {
        nextItem.focus();
        return;
      }
    }
  }

  function handleKeyDown(event: KeyboardEvent): void {
    // Consumer handler runs first; if it cancels, skip the internal close.
    // Recorded apart from `defaultPrevented`, which a nested control may already have set.
    let consumerCancelled = false;
    if (consumerOnKeyDown) {
      (consumerOnKeyDown as (e: KeyboardEvent) => void)(
        withNavigationCurrentTarget(event, () => (consumerCancelled = true)),
      );
    }

    // Resolve an Escape stashed by `dismissMobilePanel` above (CIN-428): by
    // the time this bubble-phase listener on `<nav>` runs, any nested
    // control's own keydown handler (fired at the target phase, before
    // bubbling reaches here) and the consumer handler just above have both
    // had their chance to call `preventDefault()`.
    if (event.key === 'Escape' && pendingEscapeEvent === event) {
      pendingEscapeEvent = null;
      // `handleKeyDown` runs as a plain, un-flushed consequence of the DOM's
      // own bubble-phase dispatch to <nav> (see overlay.ts's `onEscapeKeydown`
      // for the same reasoning) — flush explicitly so a second Escape
      // dispatched immediately afterward observes this close (and this
      // handler's stack release) synchronously, matching the guarantee the
      // shared escape stack gives every other overlay.
      // A MegaMenu trigger cancels Escape even with its panel closed, so in the collapsed menu a
      // closed one does not hold the bar open.
      const closedMegaMenuTrigger =
        event.target instanceof Element &&
        event.target.matches('.cinder-mega-menu__trigger[aria-expanded="false"]');
      if (!consumerCancelled && (!event.defaultPrevented || closedMegaMenuTrigger)) {
        flushSync(() => closeMobilePanel(event));
      }
      return;
    }

    if (event.defaultPrevented) return;

    if (bridgeBrandTabToPanel(event)) return;

    const navigationItem = getEventNavigationItem(event);
    if (
      event.key === 'Tab' &&
      event.target instanceof HTMLElement &&
      itemsRegionElement?.contains(event.target) &&
      bridgePanelTab(event, event.target)
    ) {
      return;
    }

    if (!navigationItem || navigationItem !== event.target) return;

    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      focusAdjacentNavigationItem(navigationItem, event.key === 'ArrowRight' ? 1 : -1);
      return;
    }

    if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
      event.preventDefault();
      if (isEnabledNavigationItem(navigationItem)) {
        navigationItem.click();
        if (!mobileMenuOpen) queueMicrotask(focusMenuToggle);
      }
    }
  }

  function withNavigationCurrentTarget<T extends Event>(event: T, onCancel?: () => void): T {
    return new Proxy(event, {
      get(target, property) {
        if (property === 'currentTarget') return navigationElement;
        if (property === 'preventDefault') {
          return () => {
            onCancel?.();
            target.preventDefault();
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
      set(target, property, value) {
        // The older way to cancel an event, which cancels this one as `preventDefault` does.
        if (property === 'returnValue' && value === false) onCancel?.();
        return Reflect.set(target, property, value, target);
      },
    });
  }
</script>

<nav
  {...rest}
  bind:this={navigationElement}
  aria-label={label}
  class={classNames('cinder-navigation', className)}
  style={[consumerStyle?.replace(/;?\s*$/, ';'), isCollapsible && `anchor-name: ${anchorName};`]
    .filter(Boolean)
    .join(' ') || undefined}
  data-collapsible={isCollapsible ? 'true' : 'false'}
  data-cinder-placement={placement}
  data-cinder-label-visibility={labelsVisible}
  data-cinder-divided={divided ? undefined : 'false'}
  data-cinder-menu-toggle-placement={menuTogglePlacement}
  data-cinder-overflow={overflow === 'wrap' && placement === 'top' && !isCollapsible
    ? 'wrap'
    : undefined}
  onclick={handleClick}
  onkeydown={handleKeyDown}
  {@attach publishBottomBarHeight}
>
  {#if isCollapsible && menuToggle && menuTogglePlacement === 'before-brand'}
    <div class="cinder-navigation__menu-toggle">
      {@render menuToggle({
        ...(browser ? { 'aria-expanded': mobileMenuOpen ? 'true' : 'false' } : {}),
        'aria-controls': regionId,
        popovertarget: regionId,
        ...(browser ? { onclick: handleToggle, onkeydown: handleToggleKeyDown } : {}),
      })}
    </div>
  {/if}

  {#if brand}
    <div class="cinder-navigation__brand">
      {@render brand()}
    </div>
  {/if}

  {#if isCollapsible && menuToggle && menuTogglePlacement === 'after-brand'}
    <div class="cinder-navigation__menu-toggle">
      {@render menuToggle({
        ...(browser ? { 'aria-expanded': mobileMenuOpen ? 'true' : 'false' } : {}),
        'aria-controls': regionId,
        popovertarget: regionId,
        ...(browser ? { onclick: handleToggle, onkeydown: handleToggleKeyDown } : {}),
      })}
    </div>
  {/if}

  <!-- A native popover, so the toggle's `popovertarget` opens it with no script. A wide bar's
       stylesheet shows it in line without opening it. -->
  <div
    bind:this={itemsRegionElement}
    id={regionId}
    popover={isCollapsible ? 'auto' : undefined}
    ontoggle={handlePopoverToggle}
    class={classNames(
      'cinder-navigation__items',
      // Keep the shared floating-surface chrome (border/radius/shadow)
      // through the exit transition too — gating this purely on the live
      // `mobileMenuOpen` bindable would strip it the instant close begins,
      // stripping the surface's border/shadow before the 200ms exit
      // transition has even started.
      isMobileLayout && (mobileMenuOpen || exitState.renderPanel)
        ? 'cinder-_floating-surface'
        : undefined,
    )}
    data-open={mobileMenuOpen ? 'true' : 'false'}
    data-cinder-mobile-panel={isMobileLayout || undefined}
    data-cinder-position-ready={anchoredItems.positionReady || undefined}
    data-cinder-adopted={openSinceBeforeHydration || undefined}
    data-cinder-visible={exitState.renderPanel ? '' : undefined}
    data-cinder-closing={exitState.isClosing ? '' : undefined}
    style={isCollapsible
      ? `position-anchor: ${anchorName}; ${anchoredItems.positionStyle ?? ''}`
      : undefined}
    inert={isCollapsible && isMobileLayout && !mobileMenuOpen ? true : undefined}
  >
    {@render items({ variant, placement, labelsVisible })}
  </div>

  {#if actions}
    <div class="cinder-navigation__actions">
      {@render actions()}
    </div>
  {/if}
</nav>
