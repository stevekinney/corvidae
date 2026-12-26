<script lang="ts" module>
  export type {
    MegaMenuItem,
    MegaMenuItemWithSections,
    MegaMenuItemWithSubmenu,
    MegaMenuLink,
    MegaMenuProps,
    MegaMenuSection,
    MegaMenuViewportPlacement,
  } from './mega-menu.types.ts';
</script>

<script lang="ts">
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import { BROWSER } from 'esm-env';
  import { tick } from 'svelte';
  import {
    nativeDisclosure,
    servedDisclosureAttributes,
  } from '@lostgradient/foundation/_internal/native-disclosure.svelte.ts';
  import { getLocaleContext } from '@lostgradient/foundation/_internal/locale-context.ts';
  import {
    elementDirectionStyleOverride,
    composedParentElement,
    observeTextDirectionMediaQueries,
    observeTextDirection,
    resolveTextDirection,
  } from '@lostgradient/foundation/_internal/text-direction.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { MegaMenuProps } from './mega-menu.types.ts';
  import MegaMenuContent from './mega-menu-content.svelte';
  import './mega-menu.css';

  let {
    id: providedId,
    items,
    openOnHover = false,
    viewportVisible = true,
    viewportPlacement = 'inline',
    indicatorVisible = true,
    label = 'Main navigation',
    dir: providedDirection,
    class: className,
    ...rest
  }: MegaMenuProps = $props();

  let navElement = $state<HTMLElement | null>(null);
  let directionRevision = $state(0);
  let directionChainRevision = $state(0);
  const localeContext = getLocaleContext();
  const generatedId = $props.id();
  let openItemId = $state<string | null>(null);
  let previousOpenIndex = $state<number | null>(null);
  let indicatorStyle = $state('');
  // Tracks the id of the item that hover-opened; cleared once the click path runs,
  // preventing the immediately-following synthesised click from closing what hover opened.
  let hoverOpenedId = $state<string | null>(null);
  // True between a pointer press inside the nav and its release, so the focus change a press
  // causes (to nothing, in Safari) is not mistaken for focus leaving the menu.
  let pointerPressedInside = false;
  const directionElement = $derived(
    providedDirection === 'auto' ? navElement : (navElement?.parentElement ?? navElement),
  );
  const resolvedDirection = $derived.by(() => {
    void directionRevision;
    if (providedDirection === 'rtl' || providedDirection === 'ltr') {
      // An explicit direction prop takes precedence over ANY ancestor —
      // resolveTextDirection()'s ignoreElementDirectionAttribute mode still
      // walks ancestors when this element has no styling hint of its own,
      // which would let an ancestor's `dir` attribute incorrectly outrank
      // an explicit prop. Only a genuine CSS override on this exact element
      // (inline style or a matching rule) should be able to override it.
      return elementDirectionStyleOverride(navElement) ?? providedDirection;
    }
    if (providedDirection === 'auto') {
      return resolveTextDirection(navElement, localeContext?.direction);
    }
    return navElement
      ? resolveTextDirection(navElement, localeContext?.direction, {
          // The rendered provider fallback is written as `dir` on the nav.
          // Ignore that generated attribute so an explicit CSS direction on
          // the menu itself still controls keyboard traversal.
          ignoreElementDirectionAttribute: true,
        })
      : resolveTextDirection(directionElement, localeContext?.direction);
  });
  const renderedDirection = $derived.by(() => {
    void directionRevision;
    if (
      providedDirection === 'auto' ||
      providedDirection === 'rtl' ||
      providedDirection === 'ltr'
    ) {
      return providedDirection;
    }
    return navElement
      ? (resolveTextDirection(navElement, localeContext?.direction, {
          ignoreElementDirectionAttribute: true,
        }) ?? null)
      : (localeContext?.direction ?? null);
  });

  // These four sources — direction-chain changes, media-query direction
  // changes, window resize, focusin/focusout anywhere in the nav, and a
  // ResizeObserver on the nav's ancestor chain — have no causal relationship
  // to each other but all end up recomputing the same two things: text
  // direction (`directionRevision`) and the active-trigger indicator
  // geometry (`updateIndicator()`). Route every one of them through
  // `scheduleIndicatorRecompute` so a burst of unrelated events (tabbing
  // through triggers, an ancestor resize) collapses into one recompute per
  // animation frame instead of one per event.
  let pendingIndicatorFrame: number | null = null;

  function scheduleIndicatorRecompute(): void {
    if (pendingIndicatorFrame !== null) return;
    pendingIndicatorFrame = requestAnimationFrame(() => {
      pendingIndicatorFrame = null;
      directionRevision += 1;
      if (openItemId !== null) updateIndicator();
    });
  }

  $effect(() => {
    return () => {
      if (pendingIndicatorFrame === null) return;
      cancelAnimationFrame(pendingIndicatorFrame);
      pendingIndicatorFrame = null;
    };
  });

  $effect(() => {
    return observeTextDirection(navElement, () => {
      // The direction-chain revision drives which ancestors the
      // ResizeObserver effect below observes — bump it synchronously so
      // that effect re-attaches to the correct chain immediately, rather
      // than deferring a structural DOM-observation change to a frame.
      directionChainRevision += 1;
      scheduleIndicatorRecompute();
    });
  });

  $effect(() =>
    observeTextDirectionMediaQueries(navElement, () => {
      scheduleIndicatorRecompute();
    }),
  );

  const openIndex = $derived(openItemId ? items.findIndex((item) => item.id === openItemId) : -1);
  const motionDirection = $derived.by(() => {
    if (openIndex < 0 || previousOpenIndex === null || previousOpenIndex === openIndex)
      return 'none';
    const movingTowardEnd =
      resolvedDirection === 'rtl' ? openIndex < previousOpenIndex : openIndex > previousOpenIndex;
    return movingTowardEnd ? 'from-end' : 'from-start';
  });
  $effect(() => {
    if (!openItemId) return;
    if (items.some((item) => item.id === openItemId)) return;
    closeMenu();
  });

  function safeDomId(value: string): string {
    return value
      .trim()
      .replaceAll(/[^A-Za-z0-9_-]+/g, '-')
      .replaceAll(/^-+|-+$/g, '');
  }

  function stableHash(value: string): string {
    return Array.from(value)
      .map((character) => (character.codePointAt(0) ?? 0).toString(16).padStart(5, '0'))
      .join('-');
  }

  const instanceId = $derived(
    safeDomId(providedId ?? generatedId) || safeDomId(generatedId) || 'menu',
  );

  function triggerId(itemId: string): string {
    const normalized = safeDomId(itemId) || 'item';
    return `cinder-mega-menu-${instanceId}-trigger-${normalized}-${stableHash(itemId)}`;
  }

  function contentId(itemId: string): string {
    const normalized = safeDomId(itemId) || 'item';
    return `cinder-mega-menu-${instanceId}-content-${normalized}-${stableHash(itemId)}`;
  }

  function submenuTriggerId(itemId: string, submenuId: string): string {
    const normalizedItem = safeDomId(itemId) || 'item';
    const normalizedSubmenu = safeDomId(submenuId) || 'submenu';
    return `cinder-mega-menu-${instanceId}-submenu-trigger-${normalizedItem}-${normalizedSubmenu}-${stableHash(`${itemId}:${submenuId}`)}`;
  }

  function submenuPanelId(itemId: string, submenuId: string): string {
    const normalizedItem = safeDomId(itemId) || 'item';
    const normalizedSubmenu = safeDomId(submenuId) || 'submenu';
    return `cinder-mega-menu-${instanceId}-submenu-panel-${normalizedItem}-${normalizedSubmenu}-${stableHash(`${itemId}:${submenuId}`)}`;
  }

  type MenuRoot = Pick<Document, 'activeElement'> & Pick<ParentNode, 'querySelector'>;

  function menuRoot(): MenuRoot | null {
    const root = navElement?.getRootNode();
    if (!root || !('activeElement' in root) || !('querySelector' in root)) return null;
    return root as MenuRoot;
  }

  function escapeIdForSelector(id: string): string {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(id);
    return id
      .replaceAll('\\', '\\\\')
      .replaceAll('"', '\\"')
      .replaceAll('\n', '\\a ')
      .replaceAll('\r', '\\d ')
      .replaceAll('\f', '\\c ');
  }

  function elementById<T extends HTMLElement = HTMLElement>(id: string): T | null {
    return menuRoot()?.querySelector<T>(`[id="${escapeIdForSelector(id)}"]`) ?? null;
  }

  function focusElementById(id: string) {
    elementById(id)?.focus();
  }

  function activeElement(): Element | null {
    return menuRoot()?.activeElement ?? null;
  }

  function updateIndicator() {
    if (!indicatorVisible || !navElement || !openItemId) {
      indicatorStyle = '';
      return;
    }
    const trigger = navElement.querySelector<HTMLElement>(`#${CSS.escape(triggerId(openItemId))}`);
    if (!trigger) {
      indicatorStyle = '';
      return;
    }
    const navRect = navElement.getBoundingClientRect();
    const triggerRect = trigger.getBoundingClientRect();
    const left = Math.max(0, triggerRect.left - navRect.left);
    indicatorStyle = `inline-size:${triggerRect.width}px;transform:translateX(${left}px);`;
  }

  function openItemByIndex(index: number) {
    const bounded = ((index % items.length) + items.length) % items.length;
    const next = items[bounded];
    if (!next) return;
    if (openIndex >= 0) previousOpenIndex = openIndex;
    openItemId = next.id;
  }

  function closeMenu(restoreFocus = false) {
    const currentItemId = openItemId;
    const shouldRestoreFocus =
      restoreFocus &&
      currentItemId !== null &&
      typeof document !== 'undefined' &&
      navElement?.contains(activeElement());

    openItemId = null;
    previousOpenIndex = null;

    if (shouldRestoreFocus && currentItemId) {
      void tick().then(() => {
        focusElementById(triggerId(currentItemId));
        return undefined;
      });
    }
  }

  function focusTriggerAt(index: number) {
    const bounded = ((index % items.length) + items.length) % items.length;
    const target = items[bounded];
    if (!target || typeof document === 'undefined') return;
    focusElementById(triggerId(target.id));
  }

  function onTriggerClick(index: number) {
    const target = items[index];
    if (!target) return;
    // If hover just opened this item, clear the flag and do nothing —
    // the synthesised click (touch / hybrid browser) must not immediately toggle it closed.
    if (hoverOpenedId === target.id) {
      hoverOpenedId = null;
      return;
    }
    hoverOpenedId = null;
    if (openItemId === target.id) {
      closeMenu();
      return;
    }
    openItemByIndex(index);
  }

  // The browser opens one too: a press before hydration, or find-in-page.
  function disclosureFor(itemId: () => string) {
    return nativeDisclosure({
      open: () => openItemId === itemId(),
      onBrowserToggle: (open) => {
        if (open) openItemByIndex(items.findIndex((item) => item.id === itemId()));
        else if (openItemId === itemId()) closeMenu();
      },
    });
  }

  function onTriggerEnter(index: number) {
    if (!openOnHover) return;
    const target = items[index];
    if (!target) return;
    hoverOpenedId = target.id;
    openItemByIndex(index);
  }

  async function focusPanelContent(itemId: string) {
    if (typeof document === 'undefined') return;
    await tick();
    const panel = elementById(contentId(itemId));
    if (!(panel instanceof HTMLElement)) return;
    const firstFocusable = panel.querySelector<HTMLElement>(
      'a[href], button:not([disabled]), summary, [tabindex]:not([tabindex="-1"])',
    );
    if (firstFocusable) {
      firstFocusable.focus();
      return;
    }
    panel.focus();
  }

  function onTriggerKeydown(event: KeyboardEvent, index: number) {
    const forwardIndexDelta = resolvedDirection === 'rtl' ? -1 : 1;
    switch (event.key) {
      case 'ArrowRight':
        event.preventDefault();
        focusTriggerAt(index + forwardIndexDelta);
        if (openItemId) openItemByIndex(index + forwardIndexDelta);
        break;
      case 'ArrowLeft':
        event.preventDefault();
        focusTriggerAt(index - forwardIndexDelta);
        if (openItemId) openItemByIndex(index - forwardIndexDelta);
        break;
      case 'Home':
        event.preventDefault();
        focusTriggerAt(0);
        if (openItemId) openItemByIndex(0);
        break;
      case 'End':
        event.preventDefault();
        focusTriggerAt(items.length - 1);
        if (openItemId) openItemByIndex(items.length - 1);
        break;
      case 'ArrowDown':
      case 'Enter':
      case ' ': {
        event.preventDefault();
        const target = items[index];
        if (!target) return;
        // Enter and Space are a disclosure toggle: on an open trigger they close it again, so the
        // trigger's aria-expanded never sticks at "true". ArrowDown always opens and moves in.
        if (event.key !== 'ArrowDown' && openItemId === target.id) {
          closeMenu();
          break;
        }
        openItemByIndex(index);
        void focusPanelContent(target.id);
        break;
      }
      case 'Escape':
        event.preventDefault();
        closeMenu();
        break;
      default:
        break;
    }
  }

  function onRootPointerDown() {
    pointerPressedInside = true;
    const release = () => {
      pointerPressedInside = false;
      document.removeEventListener('pointerup', release, true);
      document.removeEventListener('pointercancel', release, true);
    };
    document.addEventListener('pointerup', release, true);
    document.addEventListener('pointercancel', release, true);
  }

  function onRootFocusOut(event: FocusEvent) {
    if (!navElement) return;
    if (event.relatedTarget instanceof Node && navElement.contains(event.relatedTarget)) return;
    // Safari does not focus a button on click, so pressing a trigger sends focus to nothing
    // (relatedTarget null). A press that began inside the nav is a move within it, not a leave.
    if (pointerPressedInside) return;
    closeMenu();
  }

  $effect(() => {
    void resolvedDirection;
    updateIndicator();
  });

  $effect(() => {
    if (typeof window === 'undefined') return;
    const handler = () => {
      scheduleIndicatorRecompute();
    };
    window.addEventListener('resize', handler);
    return () => window.removeEventListener('resize', handler);
  });

  $effect(() => {
    if (!navElement) return;
    const element = navElement;
    const refresh = () => {
      scheduleIndicatorRecompute();
    };
    element.addEventListener('focusin', refresh);
    element.addEventListener('focusout', refresh);
    return () => {
      element.removeEventListener('focusin', refresh);
      element.removeEventListener('focusout', refresh);
    };
  });

  $effect(() => {
    void directionChainRevision;
    // Only observe ancestors while a menu item is actually open —
    // `updateIndicator` itself early-returns without `openItemId`, so
    // observing (and thus scheduling recomputes) while nothing is open
    // produces work with no visible effect.
    if (!navElement || typeof ResizeObserver === 'undefined' || openItemId === null) return;
    const observer = new ResizeObserver(() => {
      scheduleIndicatorRecompute();
    });
    let current: HTMLElement | null = navElement;
    while (current) {
      observer.observe(current);
      current = composedParentElement(current);
    }
    return () => observer.disconnect();
  });

  $effect(() => {
    if (!openOnHover || !openItemId) return;
    const closeIfOutside = (event: MouseEvent) => {
      if (!navElement) return;
      if (event.target instanceof Node && navElement.contains(event.target)) return;
      closeMenu();
    };
    document.addEventListener('mousemove', closeIfOutside, true);
    return () => document.removeEventListener('mousemove', closeIfOutside, true);
  });

  $effect(() => {
    if (!openItemId) return;
    const closeOnOutsidePointer = (event: PointerEvent | MouseEvent | TouchEvent) => {
      if (!navElement) return;
      if (event.target instanceof Node && navElement.contains(event.target)) return;
      closeMenu();
    };
    const supportsPointerEvents =
      typeof window !== 'undefined' && typeof window.PointerEvent !== 'undefined';
    if (supportsPointerEvents) {
      document.addEventListener('pointerdown', closeOnOutsidePointer as EventListener, true);
      return () =>
        document.removeEventListener('pointerdown', closeOnOutsidePointer as EventListener, true);
    }
    document.addEventListener('mousedown', closeOnOutsidePointer as EventListener, true);
    document.addEventListener('touchstart', closeOnOutsidePointer as EventListener, {
      capture: true,
      passive: true,
    });
    return () => {
      document.removeEventListener('mousedown', closeOnOutsidePointer as EventListener, true);
      document.removeEventListener('touchstart', closeOnOutsidePointer as EventListener, true);
    };
  });
</script>

<nav
  id={providedId}
  {...rest}
  dir={renderedDirection}
  bind:this={navElement}
  class={classNames('cinder-mega-menu', className)}
  aria-label={label}
  onfocusout={onRootFocusOut}
  onpointerdowncapture={onRootPointerDown}
>
  <!-- Every section is in the server HTML, one `<details>` each under a shared name, so it opens
       with no script and opening one closes the other. The stylesheet lays the triggers in one
       wrapping row and the open panel under them. -->
  <ul class="cinder-mega-menu__list">
    {#each items as item, index (item.id)}
      {const open = $derived(openItemId === item.id)}
      <li class="cinder-mega-menu__item">
        <details
          class={classNames(
            'cinder-mega-menu__disclosure',
            viewportPlacement === 'overlay' && 'cinder-mega-menu__disclosure--overlay',
          )}
          name={`cinder-mega-menu-${instanceId}`}
          {...servedDisclosureAttributes(open)}
          {@attach disclosureFor(() => item.id)}
        >
          <summary
            id={triggerId(item.id)}
            class="cinder-mega-menu__trigger"
            aria-controls={open ? contentId(item.id) : undefined}
            aria-expanded={BROWSER ? (open ? 'true' : 'false') : undefined}
            onmouseenter={() => onTriggerEnter(index)}
            onclickcapture={(event) => {
              // The state drives the element, so the browser's own toggle never runs here.
              event.preventDefault();
              onTriggerClick(index);
            }}
            onkeydown={(event) => onTriggerKeydown(event, index)}
          >
            {item.label}
            <ChevronDown class="cinder-mega-menu__chevron" aria-hidden="true" />
          </summary>

          <div class="cinder-mega-menu__frame">
            <div
              class={viewportVisible ? 'cinder-mega-menu__viewport' : undefined}
              data-cinder-viewport-placement={viewportPlacement === 'overlay'
                ? 'overlay'
                : undefined}
            >
              <MegaMenuContent
                {item}
                {open}
                motionDirection={open ? motionDirection : 'none'}
                {resolvedDirection}
                {contentId}
                {triggerId}
                {submenuTriggerId}
                {submenuPanelId}
                submenuGroupName={`cinder-mega-menu-${instanceId}-sub-${stableHash(item.id)}`}
                {elementById}
                {focusElementById}
                {closeMenu}
              />
            </div>
          </div>
        </details>
      </li>
    {/each}

    {#if indicatorVisible}
      <li class="cinder-mega-menu__indicator-track" aria-hidden="true">
        <div class="cinder-mega-menu__indicator" style={indicatorStyle}></div>
      </li>
    {/if}
  </ul>
</nav>
