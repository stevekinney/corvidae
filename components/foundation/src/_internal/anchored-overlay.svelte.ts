import type { Middleware, Padding, Placement, ReferenceElement } from '@floating-ui/dom';

export type AnchoredOverlayWidthMode = 'content' | 'match-anchor' | 'menu' | 'none';

export type AnchoredOverlayOptions = {
  open: () => boolean;
  anchor: () => ReferenceElement | null | undefined;
  panel: () => HTMLElement | null | undefined;
  arrow?: () => HTMLElement | null | undefined;
  placement?: () => Placement;
  offset?: () => number;
  /** The room kept between the panel and the screen's edges: every side, or each side named. */
  shiftPadding?: () => Padding;
  shiftCrossAxis?: () => boolean;
  /**
   * Placements to try, in order, when the preferred placement does not fit. Leave unset for
   * floating-ui's default (the opposite side only). A side submenu passes its opposite side and
   * then a placement below the row, so on a phone it drops under its row instead of sliding
   * over its parent.
   */
  fallbackPlacements?: () => Placement[] | undefined;
  arrowPadding?: () => number;
  arrowVisible?: () => boolean;
  /** Constrain the floating panel to the available block space on its resolved side. */
  size?: () => boolean;
  sizeMaxBlockSize?: () => string;
  /**
   * With `size`, for a panel that scrolls itself once its content is taller than its cap (`scrolls`
   * says when). The cap is the stylesheet's own limit or the room there is, whichever is less, but
   * never under this many pixels while the content fills them and the screen has them: on a side
   * with less room the panel covers some of its anchor instead of scrolling in a sliver. `0` keeps
   * it off the anchor.
   */
  sizeMinBlockSize?: () => number;
  widthMode?: () => AnchoredOverlayWidthMode;
  /** `undefined` leaves the choice to the helper: `absolute` inside a dialog, else `fixed`. */
  strategy?: () => 'fixed' | 'absolute' | undefined;
  /** Constrain collision calculations to the nearest owning overlay. */
  boundary?: () => Element | null | undefined;
  /**
   * Resolve the placement once per open session, then hold it.
   *
   * `autoUpdate` re-runs positioning whenever the panel resizes, and `flip` makes a
   * fresh fit decision each time. For a surface whose height tracks its content — a
   * filtered result list, say — that means typing can flip the panel across its anchor
   * and back as results narrow and widen. Locking keeps the first resolved placement,
   * so the anchored edge stays put while the list grows and shrinks.
   *
   * Collision handling still applies on open: the first resolve flips normally if the
   * preferred side does not fit. The trade is that a locked panel will not re-flip if
   * the page scrolls while it is open, so pair this with `size` to let a panel that
   * runs out of room shrink and scroll rather than overflow the viewport.
   *
   * Intended for caret-anchored filtering surfaces. Off by default: every other
   * anchored overlay keeps floating-ui's continuous flip behaviour.
   */
  lockPlacement?: () => boolean;
};

const FITS_AVAILABLE_SPACE_CLASS = 'cinder-anchored-fits-space';
const COVERS_ANCHOR_CLASS = 'cinder-anchored-covers-anchor';
const COVERS_WHEN_CRAMPED_CLASS = 'cinder-anchored-covers-when-cramped';
const SCROLLER_CLASS = 'cinder-anchored-scroller';
const DEFAULT_PLACEMENT: Placement = 'bottom-start';
const DEFAULT_OFFSET = 8;
const DEFAULT_SHIFT_PADDING = 8;
const DEFAULT_ARROW_PADDING = 6;

export function getAnchoredOverlayWidthStyle(
  widthMode: AnchoredOverlayWidthMode,
  anchorRect: DOMRect | { width: number } | null | undefined,
): string {
  if (widthMode === 'none') return '';

  if (widthMode === 'match-anchor') {
    const width = Math.max(0, anchorRect?.width ?? 0);
    return width > 0 ? `min-inline-size: ${width}px; inline-size: ${width}px;` : '';
  }

  if (widthMode === 'menu') {
    return [
      'inline-size: max-content;',
      'min-inline-size: min(12rem, calc(100vw - var(--cinder-space-4)));',
      'max-inline-size: min(24rem, calc(100vw - var(--cinder-space-4)));',
    ].join(' ');
  }

  return 'max-inline-size: min(28rem, calc(100vw - var(--cinder-space-4)));';
}

/**
 * The collision options `flip`, `size` and `shift` share, so the three always judge "does it fit"
 * against the same inset box. `flip` once ran with no padding while `shift` kept the panel 8px
 * inside the viewport: a panel that fit the space below by a few pixels stayed below, then `shift`
 * pushed it back up over its own trigger instead of `flip` choosing the side with room.
 */
export function getAnchoredOverlayCollisionOptions(
  boundary: Element | null | undefined,
  padding: Padding,
): { boundary?: Element; padding: Padding } {
  return { ...(boundary ? { boundary } : {}), padding };
}

export function getAnchoredOverlayAvailableHeightStyle(availableHeight: number): string {
  return `${Math.max(0, availableHeight)}px`;
}

export function getAnchoredOverlayMaxBlockSizeStyle(
  availableHeight: number,
  maximumBlockSize: string,
): string {
  return `min(${maximumBlockSize}, ${getAnchoredOverlayAvailableHeightStyle(availableHeight)})`;
}

export function applyAnchoredOverlayMaxBlockSize(
  panel: HTMLElement,
  availableHeight: number,
  maximumBlockSize: string,
): string {
  const value = getAnchoredOverlayMaxBlockSizeStyle(availableHeight, maximumBlockSize);
  panel.style.maxBlockSize = value;
  return value;
}

export function isAnchoredOverlayWriteCurrent(
  positioningGeneration: number,
  latestGeneration: number,
  cancelled: boolean,
): boolean {
  return !cancelled && positioningGeneration === latestGeneration;
}

// Emits only the Floating UI-computed CROSS-axis offset (`left` for a
// top/bottom placement, `top` for a left/right placement). The STATIC-axis
// offset — how far the arrow sits from the panel's near edge — is
// placement- and shape-dependent (Popover's 8px CSS-triangle needs a
// different inset than HoverCard's 10px rotated-square diamond) and must be
// owned by each consumer's own per-placement CSS
// (`[data-cinder-placement^='...']`), not hardcoded here. An inline
// static-side value would beat that CSS on specificity and silently override
// it for every consumer, correct or not.
function getArrowStyle(data: { x?: number; y?: number } | undefined) {
  if (!data) return '';

  return [data.x != null ? `left: ${data.x}px;` : '', data.y != null ? `top: ${data.y}px;` : '']
    .filter(Boolean)
    .join(' ');
}

/**
 * The smallest height a list's panel may have: one option in the part of it that scrolls, and
 * whatever stands around that part (a search field, a label, a footer). It is measured, so it holds
 * whatever a panel puts there. The panel has to be uncapped while it is asked.
 */
export function getAnchoredOverlayListFloor(panel: HTMLElement): number {
  const scroller = panel.querySelector<HTMLElement>(`.${SCROLLER_CLASS}`) ?? panel;
  const option = Math.max(
    0,
    ...Array.from(
      scroller.querySelectorAll<HTMLElement>('[role="option"]'),
      (element) => element.offsetHeight,
    ),
  );
  if (scroller !== panel) return option + panel.offsetHeight - scroller.offsetHeight;
  // The panel scrolls itself, so only its own edges stand around the options.
  const { paddingTop, paddingBottom } = getComputedStyle(panel);
  const padding = (Number.parseFloat(paddingTop) || 0) + (Number.parseFloat(paddingBottom) || 0);
  return option + padding + (panel.offsetHeight - panel.clientHeight);
}

function reportAnchoredOverlaySetupError(error: unknown): void {
  if (typeof globalThis.reportError === 'function') {
    globalThis.reportError(error);
    return;
  }

  setTimeout(() => {
    throw error;
  }, 0);
}

// Module-level (singleton) cache for the `@floating-ui/dom` dynamic import. Every anchored
// overlay on the page (ContextMenu, DropdownMenu, MenuBar, Popover, HoverCard, MultiSelect,
// Combobox, SelectionPopover, ...) shares this single in-flight/resolved promise, so the
// module is fetched at most once regardless of how many overlays exist or open.
//
// `load` is passed in by the caller (rather than this helper calling the dynamic import
// itself) so that every literal `import('@floating-ui/dom')` call site stays textually inside an
// `$effect` body. Svelte's server compilation strips `$effect` callback bodies entirely (they
// never run during SSR), which is what keeps `@floating-ui/dom` out of the SSR bundle — see the
// `'server compilation omits Floating UI runtime imports'` test. A module-scope function whose
// own body called `import('@floating-ui/dom')` would NOT be stripped for SSR.
let floatingUiModulePromise: Promise<typeof import('@floating-ui/dom')> | undefined;

function cacheFloatingUiModule(
  load: () => Promise<typeof import('@floating-ui/dom')>,
): Promise<typeof import('@floating-ui/dom')> {
  floatingUiModulePromise ??= load().catch((error: unknown) => {
    // Don't let a transient failure (offline, blocked request) permanently poison every
    // future open — clear the cache so the next attempt retries the import.
    floatingUiModulePromise = undefined;
    throw error;
  });
  return floatingUiModulePromise;
}

/** A panel's `style` attribute as the measurements found it, and as they last left it. */
type Measuring = {
  count: number;
  found: string | null;
  left: string | null | undefined;
  /** How far a panel measured without its cap was scrolled, which that height can cut short. */
  scrollTop?: number | undefined;
};

const measuring = new WeakMap<HTMLElement, Measuring>();

/** Changes a measured panel's style, noting first whatever anyone else wrote there. */
function writeWhileMeasuring(panel: HTMLElement, change: () => void): void {
  const state = measuring.get(panel);
  if (!state) return change();
  const current = panel.getAttribute('style');
  if (current !== state.left) state.found = current;
  change();
  state.left = panel.getAttribute('style');
}

/**
 * Puts a panel's own style back, unless something else has written there since the last measuring
 * change. It goes back through the CSS object model: a `style-src` policy without
 * `'unsafe-inline'` refuses a `style` attribute that script sets.
 */
function putBack(panel: HTMLElement, state: Measuring): void {
  if (panel.getAttribute('style') === state.left) {
    if (state.found === null) panel.removeAttribute('style');
    else panel.style.cssText = state.found;
  }
  if (state.scrollTop !== undefined && panel.scrollTop !== state.scrollTop) {
    panel.scrollTop = state.scrollTop;
  }
  state.left = undefined;
}

/** Ends a panel's measurements where they stand, for an overlay that closes in the middle of one. */
function stopMeasuring(panel: HTMLElement): void {
  const state = measuring.get(panel);
  if (!state) return;
  putBack(panel, state);
  measuring.delete(panel);
}

/**
 * The tallest a panel's stylesheet lets it be, for a panel whose own `style` caps nothing.
 *
 * A computed `max-block-size` is only sometimes a length: a percentage, or `min()` or `calc()` with
 * one in it, stays as written. For those the browser is asked instead: a panel given more height
 * than any limit is as tall as its limit, and is put back before anything is painted or observed.
 */
function getStylesheetHeightLimit(panel: HTMLElement): number {
  const written = getComputedStyle(panel).maxBlockSize;
  // `fit-content`, `max-content` and `min-content` are the content's own height, which is no limit:
  // written as a cap, a list filtered to one option would stay that short.
  if (written === 'none' || written === '' || written.includes('content')) return Infinity;
  if (/^[\d.]+px$/.test(written)) return Number.parseFloat(written);
  const { blockSize } = panel.style;
  panel.style.blockSize = '1000000px';
  const limit = panel.offsetHeight;
  panel.style.blockSize = blockSize;
  return limit;
}

/** How many times a panel may change size under its new coordinates before `autoUpdate` takes over. */
const SETTLING_ROUNDS = 12;

/**
 * A panel is measured as it will be written, so the first position painted is the settled one.
 *
 * Floating UI answers in the coordinates of the mode the panel is in, whatever `strategy` it is
 * asked for, and a stylesheet may hold it in the other one. A panel's width also depends on where
 * it is: it shrinks to the room between its `left` and its containing block's end, its text wraps
 * to that width, and its position is computed from the size that leaves. So the panel goes to each
 * computed position, and the position is computed again until its size there is the size it was
 * computed from. It all happens between two paints.
 *
 * The panel's own `style` is put back exactly afterwards, since a template may ignore the position
 * (a docked sheet). A panel that is not laid out has no size to settle, so it is left alone.
 *
 * `uncapped` takes an earlier cap off first, so the side is chosen by what the panel would hold and
 * not by what it was last cut to.
 */
async function measureAsWritten<T extends { x: number; y: number }>(
  panel: HTMLElement,
  strategy: 'fixed' | 'absolute',
  widthStyle: string,
  compute: () => Promise<T>,
  isCurrent: () => boolean,
  uncapped: boolean,
): Promise<T> {
  if (panel.offsetWidth === 0 && panel.offsetHeight === 0) return compute();
  const state: Measuring = measuring.get(panel) ?? { count: 0, found: null, left: undefined };
  measuring.set(panel, state);
  if (state.count === 0) state.scrollTop = uncapped ? panel.scrollTop : undefined;
  state.count += 1;
  try {
    writeWhileMeasuring(panel, () => {
      if (uncapped) panel.style.removeProperty('max-block-size');
      const origin = panel.style.left === '' ? 'left: 0px; top: 0px;' : '';
      panel.style.cssText += `; position: ${strategy}; ${origin} ${widthStyle}`;
    });
    let result = await compute();
    for (let round = 0; round < SETTLING_ROUNDS && isCurrent(); round += 1) {
      const { offsetWidth, offsetHeight } = panel;
      writeWhileMeasuring(panel, () => {
        Object.assign(panel.style, { left: `${result.x}px`, top: `${result.y}px` });
      });
      if (panel.offsetWidth === offsetWidth && panel.offsetHeight === offsetHeight) break;
      result = await compute();
    }
    return result;
  } finally {
    state.count -= 1;
    if (state.count === 0) putBack(panel, state);
  }
}

export function createAnchoredOverlay(options: AnchoredOverlayOptions) {
  let positionReady = $state(false);
  let positionStyle = $state('');
  let availableHeightStyle = $state('');
  let scrolls = $state(false);
  let resolvedPlacement = $state<Placement>(options.placement?.() ?? DEFAULT_PLACEMENT);

  /**
   * The placement held by `lockPlacement`, for as long as the overlay stays open.
   *
   * Deliberately at function scope rather than inside the positioning effect. That
   * effect reads `options.anchor()`, so it reruns whenever the anchor identity
   * changes — and CommandMenu's anchor is a `$derived` over the caret position, which
   * changes on every keystroke. A lock scoped to the effect run would therefore reset
   * on each character typed, which is precisely the interaction the lock exists to
   * stabilise: the flip decision would be retaken exactly as often as before and the
   * menu would still jump.
   *
   * Not `$state`: nothing renders from it, and making it reactive would invalidate
   * the very effect that assigns it.
   */
  let lockedPlacement: Placement | undefined;
  let arrowStyle = $state('');

  $effect(() => {
    if (!options.open()) {
      positionReady = false;
      positionStyle = '';
      availableHeightStyle = '';
      scrolls = false;
      arrowStyle = '';
      resolvedPlacement = options.placement?.() ?? DEFAULT_PLACEMENT;
      // Release the lock on CLOSE, which is the real session boundary. See the
      // declaration above for why this cannot live inside the effect.
      lockedPlacement = undefined;
      return undefined;
    }

    const anchor = options.anchor();
    const panel = options.panel();
    if (!anchor || !panel) {
      positionReady = false;
      positionStyle = '';
      availableHeightStyle = '';
      arrowStyle = '';
      return undefined;
    }

    const placement = options.placement?.() ?? DEFAULT_PLACEMENT;
    const offset = options.offset?.() ?? DEFAULT_OFFSET;
    const shiftPadding = options.shiftPadding?.() ?? DEFAULT_SHIFT_PADDING;
    const shiftCrossAxis = options.shiftCrossAxis?.() ?? false;
    const fallbackPlacements = options.fallbackPlacements?.();
    const arrowPadding = options.arrowPadding?.() ?? DEFAULT_ARROW_PADDING;
    const arrow = options.arrow?.();
    const arrowVisible = options.arrowVisible?.() ?? Boolean(arrow);
    // Classes a component puts on a panel it cannot pass options for, because Popover draws it: a
    // list shrinks to the room it has, a calendar may cover its trigger in a dialog, and a list
    // whose trigger is not what filters it may cover that trigger when nothing else shows an option.
    const fitsAvailableSpace = panel.classList.contains(FITS_AVAILABLE_SPACE_CLASS);
    const coversWhenCramped = panel.classList.contains(COVERS_WHEN_CRAMPED_CLASS);
    const staysWhole = panel.classList.contains(COVERS_ANCHOR_CLASS);
    const coversAnchor = staysWhole && panel.closest('dialog') !== null;
    const sizeEnabled = fitsAvailableSpace || (options.size?.() ?? false);
    const minimumBlockSize = options.sizeMinBlockSize?.();
    const scrollsItself = sizeEnabled && !fitsAvailableSpace && minimumBlockSize !== undefined;
    const sizeMaxBlockSize = options.sizeMaxBlockSize?.() ?? '100%';
    const widthMode = options.widthMode?.() ?? 'content';
    const strategyOverride = options.strategy?.();
    const boundary = options.boundary?.() ?? undefined;
    const lockPlacement = options.lockPlacement?.() ?? false;
    let cancelled = false;
    let generation = 0;
    let stopAutoUpdate: (() => void) | undefined;
    let boundaryResizeObserver: ResizeObserver | undefined;
    // A list's panel is resized by the cap written here. An observer still delivering when that
    // happens makes browsers report "ResizeObserver loop completed with undelivered
    // notifications", which Floating UI's cannot help, so this one looks away until the next frame.
    let listResizeObserver: ResizeObserver | undefined;
    let observeAgainFrame = 0;
    let observedSize = '';
    const lookAwayFromPanel = () => {
      if (!listResizeObserver) return;
      listResizeObserver.unobserve(panel);
      cancelAnimationFrame(observeAgainFrame);
      observeAgainFrame = requestAnimationFrame(() => listResizeObserver?.observe(panel));
    };

    void (async () => {
      const {
        arrow: arrowMiddleware,
        autoUpdate,
        computePosition,
        flip,
        limitShift,
        offset: offsetMiddleware,
        size: sizeMiddleware,
        shift,
      } = await cacheFloatingUiModule(() => import('@floating-ui/dom'));

      if (cancelled) return;

      const updatePosition = async () => {
        if (cancelled) return;
        const currentGeneration = ++generation;
        // Whether the room on this side is less than one option and what stands around it, or less
        // than the least height a panel that scrolls itself is given.
        let cramped = false;
        let overflows = false;
        if (!sizeEnabled) {
          availableHeightStyle = '';
          panel.style.removeProperty('max-block-size');
        }
        // Once a placement is locked it has to be passed as the preferred placement
        // AND `flip` has to be dropped, since flip would just re-decide and override it.
        const activePlacement = lockedPlacement ?? placement;
        const middleware: Middleware[] = [offsetMiddleware(offset)];
        if (lockedPlacement === undefined) {
          middleware.push(
            flip({
              ...getAnchoredOverlayCollisionOptions(boundary, shiftPadding),
              ...(fallbackPlacements
                ? { fallbackPlacements }
                : // A panel beside its trigger that fits on neither side, as on a phone, goes
                  // below or above it instead. Only its side counts: one that is too tall to
                  // centre on its trigger stays beside it, and `shift` moves it onto the screen.
                  /^(left|right)/.test(activePlacement)
                  ? { crossAxis: false, fallbackAxisSideDirection: 'end' as const }
                  : {}),
            }),
          );
        }
        // Beside its trigger a panel is first slid onto the screen and then capped. The other way
        // round the cap is the room around the trigger's middle, which near an edge is a sliver. A
        // list is capped to what is there and never slid, so it keeps its order.
        const slidesFirst = /^(left|right)/.test(activePlacement) && !fitsAvailableSpace;
        const sizing = sizeEnabled
          ? sizeMiddleware({
              ...getAnchoredOverlayCollisionOptions(boundary, shiftPadding),
              apply({ availableHeight }) {
                if (!isAnchoredOverlayWriteCurrent(currentGeneration, generation, cancelled))
                  return;
                writeWhileMeasuring(panel, () => {
                  if (fitsAvailableSpace) {
                    const scroller = panel.querySelector(`.${SCROLLER_CLASS}`) ?? panel;
                    const { scrollTop } = scroller;
                    // The inline cap outranks the stylesheet's own limit, so it has to keep to it.
                    panel.style.removeProperty('max-block-size');
                    const room = Math.min(availableHeight, getStylesheetHeightLimit(panel));
                    panel.style.maxBlockSize = 'none';
                    const holder = scroller === panel ? null : scroller.parentElement;
                    // Cleared first, so an earlier measure never holds this one open.
                    if (holder && holder !== panel) holder.style.removeProperty('min-block-size');
                    const floor = getAnchoredOverlayListFloor(panel);
                    // A sheet takes its height from its stylesheet, which never sees the style
                    // written here, so the floor goes on what holds the list inside it.
                    if (panel.hasAttribute('data-cinder-sheet') && holder && holder !== panel) {
                      holder.style.minBlockSize = `${getAnchoredOverlayListFloor(holder)}px`;
                    }
                    cramped = floor > room;
                    panel.toggleAttribute('data-cinder-cramped', cramped);
                    // The floor goes on the cap, so a short list keeps its own height.
                    availableHeightStyle = getAnchoredOverlayAvailableHeightStyle(
                      Math.max(floor, room),
                    );
                    panel.style.maxBlockSize = availableHeightStyle;
                    scroller.scrollTop = scrollTop;
                    return;
                  }
                  if (scrollsItself) {
                    // The inline cap outranks the stylesheet's own limit, so it has to keep to it.
                    panel.style.removeProperty('max-block-size');
                    const limit = getStylesheetHeightLimit(panel);
                    panel.style.maxBlockSize = 'none';
                    const whole = panel.offsetHeight;
                    // A calendar is asked to stay whole, as far as the screen lets it.
                    const floor = Math.min(
                      staysWhole ? Infinity : minimumBlockSize,
                      whole,
                      limit,
                      window.innerHeight - 2 * DEFAULT_SHIFT_PADDING,
                    );
                    cramped = floor > availableHeight;
                    const cap = Math.max(floor, Math.min(limit, availableHeight), 0);
                    availableHeightStyle = getAnchoredOverlayAvailableHeightStyle(cap);
                    panel.style.maxBlockSize = availableHeightStyle;
                    // Asked under the cap: a list inside the panel may have shrunk to it, and
                    // scroll by itself.
                    panel.style.overflowY = 'auto';
                    overflows = whole - cap >= 1 && panel.scrollHeight - panel.clientHeight >= 1;
                    panel.style.removeProperty('overflow-y');
                    return;
                  }
                  availableHeightStyle = applyAnchoredOverlayMaxBlockSize(
                    panel,
                    availableHeight,
                    sizeMaxBlockSize,
                  );
                });
              },
            })
          : undefined;
        if (sizing && !slidesFirst) middleware.push(sizing);
        // A dialog cannot be scrolled to a calendar that fits neither above nor below its field,
        // so that one covers the field and stays whole. The limiter keeps it touching the field,
        // so it leaves the screen with it when the dialog scrolls.
        const shiftOptions = () => {
          const coverAnchor =
            (coversAnchor || ((coversWhenCramped || scrollsItself) && cramped)) &&
            /^(top|bottom)/.test(activePlacement);
          return {
            ...getAnchoredOverlayCollisionOptions(boundary, shiftPadding),
            crossAxis: shiftCrossAxis || coverAnchor,
            ...(coverAnchor && !shiftCrossAxis ? { limiter: limitShift({ mainAxis: false }) } : {}),
          };
        };
        // Read late where it turns on the room `size` found just before.
        middleware.push(shift(coversWhenCramped || scrollsItself ? shiftOptions : shiftOptions()));
        if (sizing && slidesFirst) middleware.push(sizing);
        if (arrowVisible && arrow) {
          middleware.push(arrowMiddleware({ element: arrow, padding: arrowPadding }));
        }
        let result: Awaited<ReturnType<typeof computePosition>>;
        const strategy = strategyOverride ?? (panel.closest('dialog') ? 'absolute' : 'fixed');
        const widthStyle = getAnchoredOverlayWidthStyle(widthMode, anchor.getBoundingClientRect());
        try {
          result = await measureAsWritten(
            panel,
            strategy,
            widthStyle,
            () =>
              computePosition(anchor, panel, { placement: activePlacement, middleware, strategy }),
            () => isAnchoredOverlayWriteCurrent(currentGeneration, generation, cancelled),
            scrollsItself,
          );
        } catch {
          if (cancelled || currentGeneration !== generation) return;
          positionReady = false;
          positionStyle = '';
          arrowStyle = '';
          resolvedPlacement = activePlacement;
          return;
        }
        if (cancelled || currentGeneration !== generation) return;

        positionStyle = [
          `position: ${strategy};`,
          `left: ${result.x}px;`,
          `top: ${result.y}px;`,
          availableHeightStyle ? `max-block-size: ${availableHeightStyle};` : '',
          widthStyle,
        ]
          .filter(Boolean)
          .join(' ');
        scrolls = overflows;
        resolvedPlacement = result.placement;
        if (lockPlacement && lockedPlacement === undefined) {
          lockedPlacement = result.placement;
        }
        arrowStyle = arrowVisible ? getArrowStyle(result.middlewareData.arrow) : '';
        positionReady = true;
      };

      if (fitsAvailableSpace && typeof ResizeObserver !== 'undefined') {
        listResizeObserver = new ResizeObserver((entries) => {
          const size = `${panel.offsetWidth}x${panel.offsetHeight}`;
          // Observing the panel again reports it, changed or not.
          if (size === observedSize && entries.every((entry) => entry.target === panel)) return;
          observedSize = size;
          lookAwayFromPanel();
          void updatePosition();
        });
        if (anchor instanceof Element) listResizeObserver.observe(anchor);
        listResizeObserver.observe(panel);
        stopAutoUpdate = autoUpdate(anchor, panel, updatePosition, { elementResize: false });
      } else {
        stopAutoUpdate = autoUpdate(anchor, panel, updatePosition);
      }

      if (
        boundary &&
        boundary !== anchor &&
        boundary !== panel &&
        typeof ResizeObserver !== 'undefined'
      ) {
        boundaryResizeObserver = new ResizeObserver(() => {
          void updatePosition();
        });
        boundaryResizeObserver.observe(boundary);
      }
    })().catch((error) => {
      if (cancelled) return;
      positionReady = false;
      positionStyle = '';
      availableHeightStyle = '';
      arrowStyle = '';
      resolvedPlacement = placement;
      reportAnchoredOverlaySetupError(error);
    });

    return () => {
      cancelled = true;
      stopAutoUpdate?.();
      boundaryResizeObserver?.disconnect();
      listResizeObserver?.disconnect();
      listResizeObserver = undefined;
      cancelAnimationFrame(observeAgainFrame);
      // Before anything else changes the style, so the measuring one is still recognised.
      stopMeasuring(panel);
      panel.style.removeProperty('max-block-size');
      panel.removeAttribute('data-cinder-cramped');
      positionReady = false;
      positionStyle = '';
      availableHeightStyle = '';
      arrowStyle = '';
      resolvedPlacement = placement;
    };
  });

  return {
    get positionReady() {
      return positionReady;
    },
    get positionStyle() {
      return positionStyle;
    },
    /** With `sizeMinBlockSize`: whether the content is taller than the panel, which has to scroll. */
    get scrolls() {
      return scrolls;
    },
    get resolvedPlacement() {
      return resolvedPlacement;
    },
    get arrowStyle() {
      return arrowStyle;
    },
  };
}
