<script lang="ts" module>
  export type { DropdownMenuProps } from './dropdown-menu.types.ts';
</script>

<script lang="ts">
  import type { DropdownMenuProps } from './dropdown-menu.types.ts';
  import { tick, untrack } from 'svelte';

  import { createAnchoredOverlay } from '@lostgradient/foundation/_internal/anchored-overlay.svelte.ts';
  import { getLocaleContext } from '@lostgradient/foundation/_internal/locale-context.ts';
  import { pushEscapeHandler } from '@lostgradient/foundation/_internal/overlay.ts';
  import {
    observeTextDirection,
    resolveTextDirection,
  } from '@lostgradient/foundation/_internal/text-direction.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import {
    findTypeaheadMatch,
    isTypeaheadKey,
    TypeaheadBuffer,
  } from '@lostgradient/foundation/utilities/typeahead.ts';
  import {
    getDropdownContext,
    getDropdownRegister,
    getDropdownSetOpen,
    isPopoverOpen,
  } from '../dropdown/dropdown.context.ts';
  import { createPortalAttachment } from '@lostgradient/portal/components/portal/index.ts';
  import '@lostgradient/foundation/components/_floating-surface.css';

  function terminated(declaration: string): string {
    const trimmed = declaration.trim();
    return trimmed.length === 0 || trimmed.endsWith(';') ? trimmed : `${trimmed};`;
  }

  let {
    class: customClassName,
    children,
    dir: direction,
    style: consumerStyle,
    ...rest
  }: DropdownMenuProps = $props();

  const context = getDropdownContext();
  const registerMenu = getDropdownRegister();
  const setOpen = getDropdownSetOpen();
  const localeContext = getLocaleContext();
  let directionRevision = $state(0);
  /*
   * Resolving an inherited direction reads every stylesheet rule that could style an ancestor,
   * which is slow on a page with large stylesheets. A closed menu shows nothing, so it resolves
   * (and watches its ancestors) only while open; closed, it carries only an explicit `dir`.
   */
  const resolvedDirection = $derived.by(() => {
    void directionRevision;
    if (!context.isOpen) return direction === 'auto' ? undefined : direction;
    if (direction === 'auto') {
      return resolveTextDirection(context.anchorElement, localeContext?.direction) ?? direction;
    }
    return direction ?? resolveTextDirection(context.anchorElement, localeContext?.direction);
  });
  const fallbackAnchorElement = $derived(
    context.fallbackAnchorElement === undefined
      ? context.anchorElement
      : context.fallbackAnchorElement,
  );

  let menuElement = $state<HTMLDivElement | null>(null);
  let focusedFallbackOpen = false;
  const typeaheadBuffer = new TypeaheadBuffer();
  const preferredPlacement = $derived(context.fallbackPlacement ?? 'bottom-start');
  const anchoredFallback = createAnchoredOverlay({
    open: () => context.isOpen && !context.supportsPopover && Boolean(fallbackAnchorElement),
    anchor: () => fallbackAnchorElement,
    panel: () => menuElement,
    placement: () => preferredPlacement,
    offset: () => 4,
    // When neither side of the anchor has room for a side submenu (a phone: 192px to the right of a
    // parent that already fills the screen, and none to the left), drop it below its row. Sliding
    // it sideways instead put it over the parent's own chevron and trailing edge.
    fallbackPlacements: () =>
      preferredPlacement.startsWith('right')
        ? ['left-start', 'bottom-start', 'top-start']
        : preferredPlacement.startsWith('left')
          ? ['right-start', 'bottom-start', 'top-start']
          : undefined,
    widthMode: () => context.widthMode ?? 'menu',
  });
  const fallbackPositionStyle = $derived(
    context.fallbackPositionStyle ??
      (fallbackAnchorElement ? anchoredFallback.positionStyle : undefined),
  );
  const anchorStyle = $derived(
    context.sheet
      ? undefined
      : context.supportsPopover
        ? `position-anchor: --${context.menuId};`
        : fallbackPositionStyle,
  );
  const mergedStyle = $derived(
    [consumerStyle, anchorStyle]
      .filter((declaration): declaration is string => Boolean(declaration))
      .map(terminated)
      .join(' ') || undefined,
  );
  const fallbackPositionReady = $derived(
    context.fallbackPositionReady ??
      (fallbackAnchorElement ? anchoredFallback.positionReady : undefined),
  );
  const fallbackPortalAttachment = createPortalAttachment({
    target: () => (typeof document === 'undefined' ? null : document.body),
    source: () => context.anchorElement,
    inheritAttributes: true,
    disabled: () => context.supportsPopover,
  });

  $effect(() => {
    registerMenu(menuElement);
    return () => registerMenu(null);
  });

  // The served menu opens with no script (COR-3654), so it may already be open when this one
  // starts, its `toggle` delivered or still queued. Take up that state and leave focus where the
  // person has it.
  let openedBeforeScript = false;
  $effect(() => {
    const element = menuElement;
    if (!element) return;
    untrack(() => {
      if (!context.supportsPopover || context.isOpen || !isPopoverOpen(element)) return;
      openedBeforeScript = true;
      setOpen(true);
    });
  });

  $effect(() => {
    return () => typeaheadBuffer.reset();
  });

  $effect(() => {
    if (!context.isOpen) typeaheadBuffer.reset();
  });

  $effect(() => {
    if (!context.isOpen || (direction && direction !== 'auto')) return;
    return observeTextDirection(context.anchorElement, () => {
      directionRevision += 1;
    });
  });

  $effect(() => {
    if (context.supportsPopover || !context.isOpen) {
      focusedFallbackOpen = false;
      return;
    }
    if (focusedFallbackOpen) return;
    if (context.initialFocus === 'none') return;
    focusedFallbackOpen = true;
    void tick().then(focusInitialItem);
  });

  const MENU_ITEM_SELECTOR = [
    '[role="menuitem"]',
    '[role="menuitemcheckbox"]',
    '[role="menuitemradio"]',
  ].join(', ');

  function getAllOwnedMenuItems(): HTMLElement[] {
    if (!menuElement) return [];

    return Array.from(menuElement.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR)).filter(
      (item) => item.closest('[role="menu"]') === menuElement,
    );
  }

  function getOwnedMenuItems(): HTMLElement[] {
    return getAllOwnedMenuItems().filter((item) => !item.hasAttribute('data-disabled'));
  }

  // Roving tabindex (COR-1999). Exactly one enabled item is in the tab order:
  // the one focus is on, or the one it will land on first. Every item renders
  // `tabindex="-1"`, and axe's `scrollable-region-focusable` rule fails a
  // menu that scrolls while none of its items is tabbable, because it cannot
  // see that the arrow keys reach every row. A tab stop on the scroller would
  // compete with the focused item, so the focused item carries the stop. The
  // menu sits in the top layer (or the portaled fallback) and Tab leaves it
  // from the focused item exactly as before; only Shift+Tab from outside now
  // enters it on the current item instead of skipping past it.
  let rovingItem: HTMLElement | null = null;

  function syncRovingTabindex(preferred?: HTMLElement | null): void {
    const items = getOwnedMenuItems();
    const current =
      preferred && items.includes(preferred)
        ? preferred
        : rovingItem && items.includes(rovingItem)
          ? rovingItem
          : (items[0] ?? null);
    rovingItem = current;
    for (const item of getAllOwnedMenuItems()) {
      const tabindex = item === current ? '0' : '-1';
      if (item.getAttribute('tabindex') !== tabindex) item.setAttribute('tabindex', tabindex);
    }
  }

  function handleFocusin(event: FocusEvent): void {
    const target = event.target instanceof HTMLElement ? event.target : null;
    const item = target?.closest<HTMLElement>(MENU_ITEM_SELECTOR) ?? null;
    if (item && item.closest('[role="menu"]') === menuElement) syncRovingTabindex(item);
  }

  $effect(() => {
    const element = menuElement;
    if (!element || !context.isOpen) {
      rovingItem = null;
      return;
    }
    // A person may already be on an item of a menu opened before the script started.
    const focused = element.ownerDocument.activeElement;
    syncRovingTabindex(focused instanceof HTMLElement ? focused : null);
    // Items arrive, leave, and become disabled while the menu is open.
    const observer = new MutationObserver(() => syncRovingTabindex());
    observer.observe(element, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-disabled'],
    });
    return () => observer.disconnect();
  });

  /**
   * Focus the first (or last) item once the menu has opened, unless focus has already reached
   * an item: that happens a tick after opening, and taking focus back would make the next Enter
   * activate an item the person did not choose.
   */
  function focusInitialItem(): void {
    const active = menuElement?.ownerDocument.activeElement;
    if (active && active !== menuElement && menuElement?.contains(active)) return;
    focusMenuItem(context.initialFocus === 'last' ? -1 : 0);
  }

  function focusMenuItem(index: number): void {
    const items = getOwnedMenuItems();
    if (!items.length) {
      menuElement?.focus();
      return;
    }

    const resolvedIndex = index < 0 ? items.length - 1 : index;
    const item = items.at(resolvedIndex);
    item?.focus();
  }

  // Escape ownership (CIN-428). The local, target-scoped Escape branch is
  // deleted — the escape-stack registration below is the single Escape
  // dispatch path, and it fires whenever this menu is open regardless of
  // where focus sits. The `target.closest('[role="menu"]')` scoping in
  // handleKeydown below still applies to ArrowDown/Up/Home/End/typeahead —
  // Escape no longer needs it, since the shared stack itself arbitrates
  // between nested/sibling overlays via LIFO ordering (MenuBar's staged
  // submenu-then-menubar close falls out of this naturally: each open
  // DropdownMenu instance — submenu, then top-level — registers separately,
  // so the submenu's registration sits above the top-level's on the stack).
  //
  // Split by `context.supportsPopover`, mirroring dropdown.svelte's own
  // legacy native-popover branch: the fallback (non-popover) path dismisses
  // directly. The native-popover path must NOT call `preventDefault()` —
  // doing so would cancel the browser's own Escape close-request for the
  // top-layer `popover="auto"` element, leaving it visually open (and
  // `ontoggle` never firing to sync `context.isOpen` back to false) even
  // though this handler had already called `setOpen(false)`. Registering a
  // no-op still matters: without an entry here, a lower escape-stack overlay
  // would incorrectly react to the same keystroke, since the stack only
  // invokes the top-most handler. The browser's native light-dismiss closes
  // the popover on its own, and `handleToggle`'s `ontoggle` listener keeps
  // `context.isOpen` in sync once it does.
  function dismissMenu(event?: KeyboardEvent): void {
    event?.preventDefault();
    event?.stopPropagation();
    setOpen(false);
    context.focusTrigger();
  }

  $effect(() => {
    if (context.supportsPopover || !context.isOpen) return;
    const releaseEscape = pushEscapeHandler(dismissMenu);
    return releaseEscape;
  });

  $effect(() => {
    if (!context.supportsPopover || !context.isOpen) return;
    const releaseEscape = pushEscapeHandler(
      (event?: KeyboardEvent) => {
        // Still must not preventDefault (see above) — the browser's own
        // Escape close-request is what actually hides the popover. It DOES
        // still call stopPropagation(): the two are independent (propagation
        // only controls whether the event keeps reaching other listeners in
        // its path; only preventDefault() cancels the browser's own default
        // action), so stopping propagation here is safe and is what keeps a
        // focused descendant's own keydown listener, or a page-level Escape
        // handler, from also reacting to the same keystroke while the
        // top-most overlay's stack registration is supposed to own it.
        event?.stopPropagation();
        // Focus goes back to the trigger here rather than through native popover restoration,
        // which only acts while focus is still inside, and not at all for a menu opened inside
        // another open popover: focus then lands on `body`.
        context.focusTrigger();
      },
      { leavesKeyToBrowser: true },
    );
    return releaseEscape;
  });

  function handleKeydown(event: KeyboardEvent): void {
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.closest('[role="menu"]') !== menuElement) return;

    const itemsArray = getOwnedMenuItems();
    if (!itemsArray.length) return;
    const currentIndex = itemsArray.findIndex((item) => item === document.activeElement);

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      focusMenuItem(currentIndex < itemsArray.length - 1 ? currentIndex + 1 : 0);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      focusMenuItem(currentIndex > 0 ? currentIndex - 1 : itemsArray.length - 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      event.stopPropagation();
      focusMenuItem(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      event.stopPropagation();
      focusMenuItem(itemsArray.length - 1);
    } else if (isTypeaheadKey(event)) {
      event.preventDefault();
      event.stopPropagation();
      const match = findTypeaheadMatch(
        itemsArray.map((item, index) => ({
          value: index,
          label: item.textContent?.trim() ?? '',
          disabled: item.hasAttribute('data-disabled'),
        })),
        typeaheadBuffer.push(event.key),
        currentIndex,
      );
      if (match !== undefined) focusMenuItem(match);
    }
  }

  function handleToggle(event: ToggleEvent): void {
    const isOpenNow = event.newState === 'open';
    // The queued report of an open made before the script is not a new open: focus stays.
    const alreadyTaken = openedBeforeScript && isOpenNow;
    openedBeforeScript = false;
    setOpen(isOpenNow);

    if (isOpenNow && !alreadyTaken) {
      if (context.initialFocus === 'none') return;
      void tick().then(focusInitialItem);
    }
  }
</script>

{#if context.supportsPopover || context.isOpen}
  <div
    bind:this={menuElement}
    id={context.menuId}
    popover={context.supportsPopover ? 'auto' : undefined}
    class={classNames('cinder-_floating-surface', 'cinder-dropdown-menu', customClassName)}
    style={mergedStyle}
    role="menu"
    aria-orientation="vertical"
    data-cinder-placement={context.sheet
      ? undefined
      : context.supportsPopover
        ? preferredPlacement
        : anchoredFallback.resolvedPlacement}
    data-cinder-sheet={context.sheet ? 'docked' : undefined}
    data-cinder-served={context.servedSheetBelow}
    data-cinder-position-ready={!context.supportsPopover && fallbackPositionReady !== undefined
      ? fallbackPositionReady
      : undefined}
    tabindex={-1}
    onkeydown={handleKeydown}
    onfocusin={handleFocusin}
    ontoggle={context.supportsPopover ? handleToggle : undefined}
    {@attach fallbackPortalAttachment}
    {...rest}
    dir={resolvedDirection}
    data-cinder-explicit-direction={resolvedDirection ? 'true' : undefined}
  >
    {#if children}
      {@render children()}
    {/if}
  </div>
{/if}
