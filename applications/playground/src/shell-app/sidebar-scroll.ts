/**
 * Sidebar scroll-position persistence.
 *
 * The playground shell is a single-page app: navigating between components
 * re-renders the nav list and back/forward restores the route without
 * remounting the scroll container, so the browser silently resets it to the
 * top. This module saves the container's `scrollTop` to `sessionStorage` and
 * restores it on mount so the user keeps their place in a long component list.
 *
 * `sessionStorage` access is wrapped in try/catch — it throws in private
 * browsing, restricted content-script contexts, and when storage is disabled —
 * the same resilience pattern as the persisted theme in `component-page-theme.ts`.
 */

import type { Attachment } from 'svelte/attachments';

/** Storage key under which the sidebar's `scrollTop` is persisted. */
export const SIDEBAR_SCROLL_STORAGE_KEY = 'cinder-playground-sidebar-scroll';

/**
 * Delay before a scroll position is written to storage. Scroll fires many
 * events per gesture; debouncing collapses the burst into a single write once
 * the user pauses, so we never thrash `sessionStorage` mid-scroll.
 */
const SCROLL_PERSIST_DEBOUNCE_MS = 150;

/**
 * Read the persisted sidebar scroll offset.
 *
 * Returns `null` when nothing is stored, when the stored value is not a finite
 * non-negative number, or when `sessionStorage` access throws. Callers treat
 * `null` as "leave the scroll position untouched".
 */
export function readSidebarScroll(): number | null {
  try {
    const raw = sessionStorage.getItem(SIDEBAR_SCROLL_STORAGE_KEY);
    if (raw === null) return null;
    const value = Number.parseInt(raw, 10);
    if (!Number.isFinite(value) || value < 0) return null;
    return value;
  } catch {
    return null;
  }
}

/**
 * Persist the sidebar scroll offset. Failures (private mode, disabled storage,
 * quota) are swallowed so a blocked write never breaks scrolling.
 */
export function writeSidebarScroll(scrollTop: number): void {
  try {
    sessionStorage.setItem(SIDEBAR_SCROLL_STORAGE_KEY, String(Math.round(scrollTop)));
  } catch {
    /* ignore — degraded but functional */
  }
}

/**
 * Svelte attachment, placed after `persistScrollPosition`, that centers the current page's link when
 * it is out of view, as it is after arriving from search or a shared address. A link the reader
 * can already see is left where it is. So is the list when the current link is in the dock, which
 * is pinned in view.
 */
export const revealCurrentLink: Attachment<HTMLElement> = (element) => {
  const link = element
    .querySelector('.dx-nav__list [aria-current="page"]')
    ?.getBoundingClientRect();
  if (link === undefined || link.height === 0) return;
  const frame = element.getBoundingClientRect();
  // Search covers the top of the frame and the dock covers the bottom.
  const top = element.querySelector('.dx-nav__search')?.getBoundingClientRect().bottom ?? frame.top;
  const bottom =
    element.querySelector('.dx-nav__dock')?.getBoundingClientRect().top ?? frame.bottom;
  if (link.top >= top && link.bottom <= bottom) return;
  element.scrollTop += (link.top + link.bottom) / 2 - (top + bottom) / 2;
};

/**
 * Svelte attachment that restores the saved scroll offset on mount and writes
 * the current offset back (debounced) whenever the element scrolls.
 *
 * Cleanup clears the pending debounce timer and removes the scroll listener,
 * so teardown leaves no dangling timer or listener behind.
 *
 * @param element - The scrollable sidebar container.
 * @returns A teardown function invoked when the element is removed.
 */
export const persistScrollPosition: Attachment<HTMLElement> = (element) => {
  const restored = readSidebarScroll();
  if (restored !== null) {
    element.scrollTop = restored;
  }

  let timer: ReturnType<typeof setTimeout> | null = null;

  const handleScroll = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      writeSidebarScroll(element.scrollTop);
    }, SCROLL_PERSIST_DEBOUNCE_MS);
  };

  element.addEventListener('scroll', handleScroll, { passive: true });

  return () => {
    if (timer !== null) clearTimeout(timer);
    element.removeEventListener('scroll', handleScroll);
  };
};
