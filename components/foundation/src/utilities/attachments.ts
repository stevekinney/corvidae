import type { Attachment } from 'svelte/attachments';
import { trackDockedBar } from '../_internal/docked-bar-height.ts';
import { lockBodyScroll } from '../_internal/overlay.ts';

/**
 * Marks a surface that is docked to the bottom of the page, such as a chat's composer, so a
 * bottom `ToastRegion` sits above it, as it sits above a `DockedActionBar` or a bottom
 * `Navigation`. While the surface's bottom edge is the bottom of the viewport (above the
 * on-screen keyboard), or the top of another docked bar such as a phone's tab bar, or
 * stops short of that edge by less than its own height (its page's bottom padding), its top edge
 * counts towards the toast region's offset; the highest docked edge wins. It positions nothing:
 * the surface docks itself, and it is measured again when it changes size and when the viewport
 * or the keyboard does. A surface further up the page lifts the toasts by its own height only, and
 * one that is not drawn does not count.
 *
 * @example
 * ```svelte
 * <div class="composer-dock" {@attach dockedToBottom()}>…</div>
 * ```
 */
export function dockedToBottom(): Attachment<HTMLElement> {
  return (node) => trackDockedBar(node);
}

/**
 * Creates a body scroll lock attachment that participates in the shared
 * counted lock from `_internal/overlay.ts`. Nested overlays each call this;
 * the page scroll is only restored when the last attachment is torn down.
 *
 * Use this instead of a raw `overflow: hidden` assignment so that a Modal
 * opened inside a Drawer (or any combination of locking overlays) cannot
 * prematurely restore page scroll when only one of them closes.
 *
 * @example
 * ```svelte
 * <div {@attach createBodyScrollLock()}>Modal content</div>
 * ```
 */
export function createBodyScrollLock(): Attachment<HTMLElement> {
  return () => {
    const release = lockBodyScroll();
    return release;
  };
}

/** Pointer/click/touch events the outside-dismiss listener can key off. */
export type ClickOutsideEventType = 'click' | 'pointerdown' | 'mousedown' | 'touchstart';

export type ClickOutsideOptions = {
  /** Callback when an outside interaction occurs */
  handler: () => void;
  /** Whether the attachment is enabled — accepts a getter to stay reactive (default: true) */
  enabled?: boolean | (() => boolean);
  /**
   * Which document event triggers the outside check (default: `'click'`). Overlays that must
   * dismiss before a focus/selection change commits use `'pointerdown'` (or `'mousedown'`),
   * which fire ahead of `'click'`.
   */
  eventType?: ClickOutsideEventType;
  /**
   * Whether to listen in the capture phase (default: `true`). Capture sees the event before
   * inner stopPropagation can swallow it — the right default for a document-level dismisser.
   */
  capture?: boolean;
  /**
   * Additional elements that count as "inside" — a target within any of these (or the attach
   * node) does NOT trigger the handler. Each entry is a getter so a trigger/anchor that mounts
   * or swaps after the attachment is created still resolves freshly on each event. Returning
   * `null` skips that ref.
   */
  ignoreRefs?: Array<() => Element | null>;
};

function isInsideEventPath(event: Event, element: Element): boolean {
  const path = event.composedPath();
  return path.some((entry) => entry instanceof Node && element.contains(entry));
}

function isIgnoredEvent(event: Event, ignoreRefs: ClickOutsideOptions['ignoreRefs']): boolean {
  if (!ignoreRefs) return false;
  for (const reference of ignoreRefs) {
    const element = reference();
    if (element && isInsideEventPath(event, element)) return true;
  }
  return false;
}

/**
 * Creates an outside-interaction attachment that calls a handler when a `click`, `pointerdown`,
 * `mousedown`, or `touchstart` lands outside the attached element (and outside any `ignoreRefs`).
 * This is the single canonical mechanism for overlay light-dismiss — dropdowns, menus, popovers —
 * so each overlay does not hand-roll its own `document` listener and inside/trigger exclusion
 * (see `OVERLAY-POLICY.md` § Outside-click).
 *
 * @example
 * ```svelte
 * <div {@attach createClickOutside({ handler: () => isOpen = false, enabled: () => isOpen })}>
 *   Dropdown content
 * </div>
 * ```
 *
 * @example With a separate trigger that must not count as outside, dismissing on pointerdown:
 * ```svelte
 * <div {@attach createClickOutside({
 *   handler: close,
 *   enabled: () => open,
 *   eventType: 'pointerdown',
 *   ignoreRefs: [() => triggerElement],
 * })}>...</div>
 * ```
 */
export function createClickOutside(options: ClickOutsideOptions): Attachment<HTMLElement> {
  const { handler, enabled = true, eventType = 'click', capture = true, ignoreRefs } = options;

  return (node: HTMLElement) => {
    function handleEvent(event: MouseEvent | PointerEvent | TouchEvent) {
      const isEnabled = typeof enabled === 'function' ? enabled() : enabled;
      if (!isEnabled) return;
      if (event.type === 'touchstart' && !event.cancelable) return;
      const target = event.target;
      // A non-Node (or null) target is treated as outside the node.
      if (!(target instanceof Node)) {
        handler();
        return;
      }
      if (isInsideEventPath(event, node)) return;
      if (isIgnoredEvent(event, ignoreRefs)) return;
      handler();
    }

    document.addEventListener(eventType, handleEvent, capture);

    return () => {
      document.removeEventListener(eventType, handleEvent, capture);
    };
  };
}

/** Options for {@link overflowFade}. */
export type OverflowFadeOptions = {
  /**
   * Puts the container in the tab order (`tabindex="0"`) while its content overflows, and takes it
   * out (`tabindex="-1"`, still focusable from script) while it fits. A scroll container whose
   * content holds no focusable element is otherwise unreachable from the keyboard, so its overflow
   * cannot be scrolled without a pointer (WCAG 2.1.1; axe `scrollable-region-focusable`).
   */
  keyboardScrollable?: boolean;
  /**
   * Also marks the container `data-cinder-scrollable` for as long as its content overflows, at any
   * scroll position. `data-cinder-overflows` clears at the end of the scroll; this one does not,
   * so a dialog can keep its header and footer rules while its body scrolls at all.
   */
  markScrollable?: boolean;
};

/**
 * Marks scroll containers that have more content below the visible area.
 * Intended for overlay bodies that show a bottom fade (opaque overlay, never
 * a mask — see `_scroll-fade.css`) while scrollable.
 *
 * Only `node` itself is observed with `ResizeObserver` — it catches the
 * container's own box changing (viewport resize, a sidebar collapsing, a
 * layout pass). Because `node` scrolls (`overflow-y: auto` with a fixed/flex
 * height), content growing or shrinking INSIDE it does not resize `node`'s
 * own box, so that case is covered separately by a `MutationObserver` that
 * schedules a re-measure directly on any child/text/relevant-attribute
 * change. Re-measuring `scrollHeight`/`clientHeight` is a cheap property
 * read, so the mutation callback does not need an observer of its own.
 *
 * This replaces an earlier version that additionally registered a
 * `ResizeObserver` on every descendant (`node.querySelectorAll('*')`,
 * re-synced on every mutation) to catch a size change that occurs without a
 * DOM mutation. That is fine for a handful of nodes in a Modal body, but
 * registers thousands of observers on a long scroll surface such as a chat
 * timeline. Dropping that exhaustive case for a large, real perf win is a
 * deliberate trade-off — the common version of it, an `<img src>` swap (a
 * lazy-load library resolving an attachment thumbnail, for example), IS
 * still covered: `src` is in the `attributeFilter` below, so it schedules a
 * re-measure like any other tracked mutation. What remains uncovered is
 * narrower — a genuinely mutation-less size change, such as a `<canvas>`
 * redraw or a webfont finishing load and reflowing existing text — which is
 * rare enough that every path this attachment is actually exercised through
 * (content added/removed, text/attribute changes, scrolling, container
 * resize) is still covered.
 */
export function overflowFade(options: OverflowFadeOptions = {}): Attachment<HTMLElement> {
  return (node) => {
    if (typeof ResizeObserver === 'undefined') {
      node.removeAttribute('data-cinder-overflows');
      return undefined;
    }

    const update = () => {
      const overflows = node.scrollHeight - node.clientHeight > 1;
      const atBottom = node.scrollTop + node.clientHeight >= node.scrollHeight - 1;
      node.toggleAttribute('data-cinder-overflows', overflows && !atBottom);
      if (options.markScrollable === true) {
        node.toggleAttribute('data-cinder-scrollable', overflows);
      }
      if (options.keyboardScrollable === true) {
        node.setAttribute('tabindex', overflows ? '0' : '-1');
      }
    };

    const requestFrame =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame
        : (callback: FrameRequestCallback) => window.setTimeout(() => callback(performance.now()));
    const cancelFrame =
      typeof cancelAnimationFrame === 'function'
        ? cancelAnimationFrame
        : (handle: number) => window.clearTimeout(handle);

    let frame = 0;
    const scheduleUpdate = () => {
      if (frame) return;
      frame = requestFrame(() => {
        frame = 0;
        update();
      });
    };

    const resizeObserver = new ResizeObserver(scheduleUpdate);
    resizeObserver.observe(node);

    const mutationObserver =
      typeof MutationObserver === 'undefined' ? null : new MutationObserver(scheduleUpdate);

    mutationObserver?.observe(node, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['hidden', 'class', 'style', 'aria-hidden', 'src'],
    });

    node.addEventListener('scroll', scheduleUpdate, { passive: true });
    update();

    return () => {
      if (frame) cancelFrame(frame);
      resizeObserver.disconnect();
      mutationObserver?.disconnect();
      node.removeEventListener('scroll', scheduleUpdate);
    };
  };
}

/** Which scroll axis {@link overflowShadow} measures and reports. */
export type OverflowShadowAxis = 'inline' | 'block';

const OVERFLOW_SHADOW_ATTRIBUTE: Record<OverflowShadowAxis, string> = {
  inline: 'data-cinder-overflows-inline',
  block: 'data-cinder-overflows-block',
};

/**
 * Marks scroll containers that have MORE content than fits on the given
 * axis, in EITHER direction — unlike {@link overflowFade}, this is not
 * scroll-position-aware (no `scroll` listener, no "am I at the end"
 * suppression). It backs the data-grid `--_cinder-data-grid-overflow-shadow`
 * inset-shadow affordance (see `data-grid.css`), which paints BOTH edges
 * whenever content overflows, regardless of current scroll position — the
 * inset shadow is decoration on the scroll container's own (non-scrolling)
 * box, so it stays pinned at the true edges as content scrolls underneath.
 *
 * `node`'s own box is observed with `ResizeObserver` (container resize), and
 * content changes are caught by a `MutationObserver` that schedules a
 * re-measure directly — the same lean design as `overflowFade`, see its doc
 * comment for the full rationale.
 */
export function overflowShadow(axis: OverflowShadowAxis): Attachment<HTMLElement> {
  const attributeName = OVERFLOW_SHADOW_ATTRIBUTE[axis];

  return (node) => {
    if (typeof ResizeObserver === 'undefined') {
      node.removeAttribute(attributeName);
      return undefined;
    }

    const update = () => {
      const overflows =
        axis === 'inline'
          ? node.scrollWidth - node.clientWidth > 1
          : node.scrollHeight - node.clientHeight > 1;
      node.toggleAttribute(attributeName, overflows);
    };

    const requestFrame =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame
        : (callback: FrameRequestCallback) => window.setTimeout(() => callback(performance.now()));
    const cancelFrame =
      typeof cancelAnimationFrame === 'function'
        ? cancelAnimationFrame
        : (handle: number) => window.clearTimeout(handle);

    let frame = 0;
    const scheduleUpdate = () => {
      if (frame) return;
      frame = requestFrame(() => {
        frame = 0;
        update();
      });
    };

    const resizeObserver = new ResizeObserver(scheduleUpdate);
    resizeObserver.observe(node);

    const mutationObserver =
      typeof MutationObserver === 'undefined' ? null : new MutationObserver(scheduleUpdate);

    mutationObserver?.observe(node, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['hidden', 'class', 'style', 'aria-hidden', 'src'],
    });

    update();

    return () => {
      if (frame) cancelFrame(frame);
      resizeObserver.disconnect();
      mutationObserver?.disconnect();
    };
  };
}

/** Which scroll axis {@link overflowFadeEdges} measures and reports. */
export type OverflowFadeEdgesAxis = 'block' | 'inline';

const OVERFLOW_FADE_START_ATTRIBUTE: Record<OverflowFadeEdgesAxis, string> = {
  block: 'data-cinder-overflows-start',
  inline: 'data-cinder-overflows-inline-start',
};
const OVERFLOW_FADE_END_ATTRIBUTE: Record<OverflowFadeEdgesAxis, string> = {
  block: 'data-cinder-overflows',
  inline: 'data-cinder-overflows-inline-end',
};

/**
 * Marks a scroll container that has more content on EITHER side of the given
 * axis — the fallback driver for a both-edges `_scroll-fade.css` recipe
 * (`.cinder-_scroll-fade` + `.cinder-_scroll-fade-start` for block, or the
 * `-inline-start`/`-inline-end` pair for inline). Unlike {@link overflowFade}
 * (single, block-end-only edge), this reports each edge independently based
 * on real scroll position: the start edge fades in once scrolled away from
 * the very start, and the end edge fades out once scrolled to the very end —
 * so a container that is fully scrolled to one edge never shows a fade
 * toward content that is not there.
 *
 * Shares the same lean container-ResizeObserver + content-MutationObserver +
 * passive-scroll-listener design as {@link overflowFade}; see its doc
 * comment for the full perf rationale.
 */
export function overflowFadeEdges(axis: OverflowFadeEdgesAxis): Attachment<HTMLElement> {
  const startAttribute = OVERFLOW_FADE_START_ATTRIBUTE[axis];
  const endAttribute = OVERFLOW_FADE_END_ATTRIBUTE[axis];

  return (node) => {
    if (typeof ResizeObserver === 'undefined') {
      node.removeAttribute(startAttribute);
      node.removeAttribute(endAttribute);
      return undefined;
    }

    const update = () => {
      const contentExtent = axis === 'block' ? node.scrollHeight : node.scrollWidth;
      const viewportExtent = axis === 'block' ? node.clientHeight : node.clientWidth;
      const overflows = contentExtent - viewportExtent > 1;
      // A `-reverse` scroller begins at its end edge, so what it has travelled is measured from
      // there.
      const style = getComputedStyle(node);
      const reversed =
        style.flexDirection === (axis === 'block' ? 'column-reverse' : 'row-reverse');
      // How far the scroller is from where it began. A right-to-left one, and a `-reverse` one,
      // count from zero down to a negative number. Anything on the other side of zero is a bounce
      // past the start, which has travelled nowhere.
      const counts = reversed !== (axis === 'inline' && style.direction === 'rtl') ? -1 : 1;
      const position = axis === 'block' ? node.scrollTop : node.scrollLeft;
      const travelled = Math.max(0, counts * position);
      const scrollPosition = reversed ? contentExtent - viewportExtent - travelled : travelled;
      const atStart = scrollPosition <= 1;
      const atEnd = scrollPosition + viewportExtent >= contentExtent - 1;
      node.toggleAttribute(startAttribute, overflows && !atStart);
      node.toggleAttribute(endAttribute, overflows && !atEnd);
    };

    const requestFrame =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame
        : (callback: FrameRequestCallback) => window.setTimeout(() => callback(performance.now()));
    const cancelFrame =
      typeof cancelAnimationFrame === 'function'
        ? cancelAnimationFrame
        : (handle: number) => window.clearTimeout(handle);

    let frame = 0;
    const scheduleUpdate = () => {
      if (frame) return;
      frame = requestFrame(() => {
        frame = 0;
        update();
      });
    };

    const resizeObserver = new ResizeObserver(scheduleUpdate);
    resizeObserver.observe(node);
    // A scroller keeps its own size while its content grows (a late font, a chip's name settling),
    // so the scroller's box alone would leave the fade stale: each child is measured too.
    const observeChildren = () => {
      for (const child of node.children) resizeObserver.observe(child);
    };
    observeChildren();

    const mutationObserver =
      typeof MutationObserver === 'undefined'
        ? null
        : new MutationObserver(() => {
            observeChildren();
            scheduleUpdate();
          });

    mutationObserver?.observe(node, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['hidden', 'class', 'style', 'aria-hidden', 'src'],
    });

    node.addEventListener('scroll', scheduleUpdate, { passive: true });
    update();

    return () => {
      if (frame) cancelFrame(frame);
      resizeObserver.disconnect();
      mutationObserver?.disconnect();
      node.removeEventListener('scroll', scheduleUpdate);
      node.removeAttribute(startAttribute);
      node.removeAttribute(endAttribute);
    };
  };
}

/**
 * Fades the edges of a scroller where content is hidden past them: a mask over the scroller's own
 * content, driven by its scroll position, so it works over any background in both themes (see
 * `_scroll-edge-fade.css`). An edge fades only while there is more content past it, so the start of
 * the scroll is crisp at the leading edge, the middle fades both, and a scroller that fits fades
 * neither. The fade takes no pointer events and no layout, and the fading axis's `scroll-padding`
 * is the fade's size, so a focused item scrolls clear of it.
 *
 * Put it on a scroller that paints no background of its own; a mask would fade the surface too.
 */
export function scrollEdgeFade(axis: OverflowFadeEdgesAxis): Attachment<HTMLElement> {
  const measure = overflowFadeEdges(axis);
  return (node) => {
    node.setAttribute('data-cinder-edge-fade', axis);
    const stop = measure(node);
    return () => {
      stop?.();
      node.removeAttribute('data-cinder-edge-fade');
    };
  };
}
