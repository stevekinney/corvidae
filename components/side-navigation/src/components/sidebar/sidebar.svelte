<script lang="ts" module>
  export type { SidebarProps } from './sidebar.types.ts';
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import type { SidebarProps } from './sidebar.types.ts';

  import { setSidebarContext, type SidebarContextValue } from '../../_internal/sidebar-context.ts';
  import { lockBodyScroll, pushEscapeHandler } from '@lostgradient/foundation/_internal/overlay.ts';
  import { isSimpleCssLength } from '@lostgradient/foundation/_internal/viewport-below.svelte.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import {
    getSequentialFocusTargets,
    restoreFocusTo,
  } from '@lostgradient/foundation/utilities/focus.ts';
  import { createFocusTrap } from '@lostgradient/focus-trap/components/focus-trap/index.ts';
  import { SIDEBAR_MOBILE_BREAKPOINT } from './sidebar.constants.ts';
  import './sidebar.css';

  type SidebarRuntimeProps = SidebarProps & {
    'aria-label'?: unknown;
    'aria-labelledby'?: unknown;
  };

  let {
    id: providedId,
    collapsed = $bindable(false),
    onCollapsedChange,
    label = 'Sidebar',
    mobileBreakpoint = SIDEBAR_MOBILE_BREAKPOINT,
    drawerQuery,
    railLabels = false,
    closeLabel = 'Close navigation',
    class: className,
    navigation: navigationSnippet,
    footer: footerSnippet,
    'aria-label': _ariaLabelAttribute,
    'aria-labelledby': _ariaLabelledbyAttribute,
    ...rest
  }: SidebarRuntimeProps = $props();

  const generatedId = $props.id();
  // The close controls name the sidebar through `popovertarget`, so it always has an id.
  const sidebarId = $derived(providedId ?? generatedId);

  const validatedLabel = $derived.by(() => {
    if (label.trim() === '') {
      devWarn('[cinder/Sidebar] label is empty — pass a non-empty label.');
      return undefined;
    }
    return label;
  });

  const validatedMobileBreakpoint = $derived.by(() => {
    if (typeof mobileBreakpoint !== 'string') {
      throw new Error('Sidebar mobileBreakpoint must be a CSS length such as "639.98px".');
    }
    const value = mobileBreakpoint.trim();
    if (!isSimpleCssLength(value)) {
      throw new Error('Sidebar mobileBreakpoint must be a CSS length such as "639.98px".');
    }
    return value;
  });

  // A comma in a media query list is "or", so the drawer shows below the breakpoint and wherever
  // `drawerQuery` also matches. The extra query is read after hydration only; the server markup
  // keeps the inline column, as it does for the breakpoint's own fallback style.
  const mobileMediaQuery = $derived(
    drawerQuery === undefined || drawerQuery.trim() === ''
      ? `(max-width: ${validatedMobileBreakpoint})`
      : `(max-width: ${validatedMobileBreakpoint}), ${drawerQuery.trim()}`,
  );
  // A browser without popovers drops the whole block and shows the sidebar in line.
  const responsiveFallbackCss = $derived(
    `@supports selector(:popover-open) { @media (max-width: ${validatedMobileBreakpoint}) { .cinder-sidebar--desktop[data-cinder-sidebar-mobile-breakpoint="${validatedMobileBreakpoint}"][data-cinder-ssr-mobile-fallback]:not(:popover-open), .cinder-sidebar--desktop[data-cinder-sidebar-mobile-breakpoint="${validatedMobileBreakpoint}"][data-cinder-collapsed]:not(:popover-open) { display: none; } } }`,
  );

  let element = $state<HTMLElement | null>(null);

  function isPopoverOpen(node: HTMLElement): boolean {
    return typeof node.showPopover === 'function' && node.matches(':popover-open');
  }

  // The fully-parenthesized form is required — `window.matchMedia` rejects
  // bare media feature expressions on Firefox and Safari.
  // Keep the fallback explicit for SSR-contract test environments where
  // `window.matchMedia` is unavailable.
  const hasMatchMedia = typeof window !== 'undefined' && typeof window.matchMedia === 'function';
  let syncedMobileMediaQuery = $state(false);
  let mobile = $state(false);
  // The value the page had for the wide layout, when one was seen. A phone's closed drawer is
  // `collapsed` too, and must not become the wide sidebar's icon rail.
  let wideCollapsed: boolean | undefined;
  $effect(() => {
    const next = collapsed;
    // The query itself is asked, not `mobile`: a parent that answers the same query may change
    // `collapsed` before this component's own listener has run.
    if (hasMatchMedia && !window.matchMedia(mobileMediaQuery).matches) wideCollapsed = next;
  });
  $effect(() => {
    if (!hasMatchMedia) return undefined;
    const list = window.matchMedia(mobileMediaQuery);
    const update = () => {
      const wasMobile = untrack(() => mobile);
      mobile = list.matches;
      syncedMobileMediaQuery = true;
      // On a phone the sidebar starts closed, unless the person opened it before this ran.
      if (list.matches && !wasMobile) {
        untrack(() => {
          // A page loaded on a phone with `collapsed` unset wants an expanded sidebar when wide.
          if (!collapsed) wideCollapsed ??= false;
          setCollapsed(element === null || !isPopoverOpen(element));
        });
      } else if (!list.matches && wasMobile) {
        untrack(() => {
          if (wideCollapsed !== undefined) setCollapsed(wideCollapsed);
        });
      }
    };
    update();

    if (typeof list.addEventListener === 'function') {
      list.addEventListener('change', update);
      return () => {
        list.removeEventListener('change', update);
      };
    }

    if (typeof list.addListener === 'function') {
      list.addListener(update);
      return () => {
        list.removeListener(update);
      };
    }
    return undefined;
  });
  const usesSsrResponsiveFallback = $derived(!syncedMobileMediaQuery);
  const rendersCustomResponsiveFallbackStyle = $derived(
    usesSsrResponsiveFallback && validatedMobileBreakpoint !== SIDEBAR_MOBILE_BREAKPOINT,
  );
  const openOnMobile = $derived(mobile && !collapsed);

  function setCollapsed(nextCollapsed: boolean): void {
    if (collapsed === nextCollapsed) return;
    collapsed = nextCollapsed;
    onCollapsedChange?.(nextCollapsed);
  }

  /**
   * Makes the rest of the page inert, as a modal dialog does, and returns what undoes it. A modal
   * dialog opened over the drawer still works: it escapes the inertness around it.
   */
  function makeOutsideInert(node: HTMLElement): () => void {
    const changed: Element[] = [];
    let current: Element = node;
    while (current !== document.body && current.parentElement) {
      for (const sibling of current.parentElement.children) {
        if (sibling === current || sibling.hasAttribute('inert')) continue;
        sibling.setAttribute('inert', '');
        changed.push(sibling);
      }
      current = current.parentElement;
    }
    return () => {
      for (const sibling of changed) sibling.removeAttribute('inert');
    };
  }

  /**
   * Slides the panel back to its edge, then closes the popover, and returns what calls that off.
   * The stylesheet alone slides it only where a browser can animate `display`.
   */
  function slideOut(node: HTMLElement): () => void {
    node.setAttribute('data-cinder-closing', '');
    // Asking for the animations applies the new style, so the slide is already among them. Only
    // the drawer's own count: what it holds, a `Spinner` say, may animate for ever. The backdrop's
    // animation names the popover as its target.
    const panel = node.querySelector(':scope > .cinder-sidebar__panel');
    const moving = (node.getAnimations?.({ subtree: true }) ?? []).filter((animation) => {
      const { target } = animation.effect as KeyframeEffect;
      return target === node || target === panel;
    });
    let calledOff = false;
    const close = () => {
      if (calledOff) return;
      // A page that widened meanwhile has already closed it, by taking the `popover` attribute.
      if (isPopoverOpen(node)) node.hidePopover();
      node.removeAttribute('data-cinder-closing');
    };
    if (moving.length === 0) close();
    else void Promise.allSettled(moving.map((animation) => animation.finished)).then(close);
    return () => {
      calledOff = true;
      node.removeAttribute('data-cinder-closing');
    };
  }

  // The state drives the popover.
  $effect(() => {
    const node = element;
    // A page that widens ends a slide at once: reading `mobile` runs the slide's teardown.
    if (!node || !syncedMobileMediaQuery || !mobile || typeof node.showPopover !== 'function')
      return undefined;
    const open = isPopoverOpen(node);
    const shown = openOnMobile;
    node.removeAttribute('data-cinder-closing');
    if (shown && !open) node.showPopover();
    else if (!shown && open) return slideOut(node);
    return undefined;
  });

  // Both close controls name the popover, which closes it with no script. Hydrated, the state
  // closes it instead, so that the panel slides out first.
  function handleClose(event: MouseEvent): void {
    if (!mobile) return;
    event.preventDefault();
    setCollapsed(true);
  }

  // The browser opens and closes it too: `popovertarget`, Escape and a press outside.
  function handleToggle(event: Event): void {
    if (event.target !== element || !element || !mobile) return;
    setCollapsed(!isPopoverOpen(element));
  }

  // Safari focuses no button on a press, so the control that opened the sidebar is remembered.
  let pressedControl: HTMLElement | null = null;
  $effect(() => {
    if (!mobile) return undefined;
    const remember = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || element?.contains(event.target)) return;
      pressedControl = event.target.closest<HTMLElement>('button, [popovertarget]');
    };
    document.addEventListener('click', remember, true);
    return () => document.removeEventListener('click', remember, true);
  });

  $effect(() => {
    const node = element;
    if (!node || !openOnMobile || typeof node.showPopover !== 'function') return undefined;
    const focused = document.activeElement;
    const opener =
      focused instanceof HTMLElement && focused !== document.body && !node.contains(focused)
        ? focused
        : pressedControl;
    const releaseScrollLock = lockBodyScroll();
    const releaseInert = makeOutsideInert(node);
    const releaseEscape = pushEscapeHandler((event) => {
      event.preventDefault();
      setCollapsed(true);
    });
    // Reading starts at the top of the panel, with no ring on the close button.
    if (!node.contains(document.activeElement)) node.focus({ preventScroll: true });
    return () => {
      releaseScrollLock();
      releaseEscape();
      // Before focus goes back: an inert control takes none.
      releaseInert();
      const active = document.activeElement;
      if (active === null || active === document.body || node.contains(active)) {
        restoreFocusTo(opener);
      }
    };
  });

  // The focus trap wraps at the first and last control; the panel itself sits before the first.
  function handleKeydown(event: KeyboardEvent): void {
    if (!openOnMobile || event.key !== 'Tab' || !event.shiftKey || event.target !== element) return;
    event.preventDefault();
    getSequentialFocusTargets(element).at(-1)?.focus();
  }

  const context: SidebarContextValue = {
    get collapsed() {
      return collapsed && !mobile;
    },
    expand() {
      setCollapsed(false);
    },
  };
  setSidebarContext(context);
</script>

{#if rendersCustomResponsiveFallbackStyle}
  <svelte:element this={"style"} data-cinder-sidebar-breakpoint-style>
    {responsiveFallbackCss}
  </svelte:element>
{/if}

<!-- One element in line and as a phone drawer: the stylesheet shows the popover in line above the
     breakpoint, and below it the popover is closed until something opens it. -->
<!-- svelte-ignore a11y_no_noninteractive_element_to_interactive_role -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<!-- The tab stop is -1, and only while the drawer is a modal dialog, which takes its focus. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<aside
  bind:this={element}
  {...rest}
  id={sidebarId}
  popover={syncedMobileMediaQuery && !mobile ? undefined : 'auto'}
  class={classNames(
    'cinder-sidebar',
    'cinder-sidebar--desktop',
    mobile && 'cinder-sidebar--mobile',
    className,
  )}
  role={openOnMobile ? 'dialog' : undefined}
  aria-modal={openOnMobile ? 'true' : undefined}
  aria-label={validatedLabel}
  tabindex={openOnMobile ? -1 : undefined}
  data-cinder-sidebar-mobile-breakpoint={validatedMobileBreakpoint}
  data-cinder-collapsed={collapsed && !mobile ? '' : undefined}
  data-cinder-rail-labels={railLabels ? '' : undefined}
  data-cinder-ssr-mobile-fallback={usesSsrResponsiveFallback ? '' : undefined}
  style:--cinder-sidebar-mobile-breakpoint={validatedMobileBreakpoint}
  ontoggle={handleToggle}
  onkeydown={handleKeydown}
  {@attach createFocusTrap({
    active: () => openOnMobile,
    restoreFocus: false,
    manageInitialFocus: false,
  })}
>
  <div class="cinder-sidebar__panel">
    {#if usesSsrResponsiveFallback || mobile}
      <header class="cinder-sidebar__header">
        <h2 class="cinder-sidebar__title">{validatedLabel}</h2>
        <button
          type="button"
          class="cinder-sidebar__close"
          popovertarget={sidebarId}
          popovertargetaction="hide"
          aria-label={closeLabel}
          onclick={handleClose}
        >
          <svg
            class="cinder-sidebar__close-icon"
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
      </header>
    {/if}

    {#if navigationSnippet}
      <!-- SideNavigation owns the navigation landmark and its accessible name.
           This wrapper is structural so the documented composition never nests
           one navigation landmark inside another. -->
      <div class="cinder-sidebar__nav">
        {@render navigationSnippet()}
      </div>
    {/if}

    {#if footerSnippet}
      <div class="cinder-sidebar__footer">
        {@render footerSnippet()}
      </div>
    {/if}
  </div>
  <!-- The rest of the screen. A browser's popover backdrop takes no pointer events, so the sidebar
       covers the page itself; this closes it, with or without a script. -->
  {#if usesSsrResponsiveFallback || mobile}
    <button
      type="button"
      class="cinder-sidebar__scrim"
      popovertarget={sidebarId}
      popovertargetaction="hide"
      tabindex="-1"
      aria-hidden="true"
      onclick={handleClose}
    ></button>
  {/if}
</aside>
