import {
  DRAG_DAMPING,
  DRAG_FRICTION,
  DRAG_SETTLE_VELOCITY_EPSILON,
  damp,
  dragSnap,
  landingPlace,
  project,
  shouldSnap,
  snapSelect,
} from './drag-scroll-physics.ts';

const DRAG_THRESHOLD_PX = 10;

/**
 * A press on one of these, or inside it, is its own: what the page made draggable, and the controls
 * that are dragged themselves. The scroller neither captures it nor moves under it.
 */
const OWNS_ITS_DRAG = '[draggable="true"], input[type="range"], audio, video';

/*
 * Which presses the scroller owns, by what is under way when one arrives:
 *
 * - Nothing: a mouse press is followed, unless it lands on what drags itself (`OWNS_ITS_DRAG`).
 *   Past the threshold the scroller takes the pointer and the drag is its own.
 * - Something inside takes the pointer before then, as a widget does that drags itself: the press
 *   is let go, and nothing moves under it.
 * - A drag: the scroller holds the pointer until the release.
 * - A glide, or a scroll the caller started (`onPress` says where to): a press stops it. Let go, or
 *   taken from inside, without a drag, the row goes on to the place it was heading for, where there
 *   are places to rest.
 */

/**
 * Fine-pointer (mouse) drag-to-scroll for a native scroll container along a
 * single axis, in the house attachment style of `useResizeObserver`:
 * `(node) => cleanup`. Owns pointer capture, a rAF-driven momentum ticker,
 * and the `scroll-snap-type` swap that lets the physics run without the
 * browser's native snapping fighting it.
 *
 * Touch and pen are untouched — they already pan the native scroller, and
 * layering this engine under them would double-handle the gesture; a
 * hardware-level `pointerType === 'mouse'` check enforces that. The `enabled`
 * option is the caller's responsibility for everything else this shouldn't
 * run under — a `(hover: hover) and (pointer: fine)` `MediaQuery` (never a
 * bare `matchMedia` call) and `!prefersReducedMotion`, since momentum and
 * rubber-band are exactly the inertial motion that preference is about.
 *
 * Snap points are supplied by the caller (`getSnapPositions`) rather than
 * inferred from DOM shape, so this stays reusable across consumers with
 * different child structures (Carousel's slides, ScrollArea's arbitrary
 * content). With them a released drag goes to the place nearest to where it was
 * let go and at least one on, whatever its speed. Omit it for a non-snapping
 * scroller: that one is thrown, and coasts to a natural stop.
 */
export function useDragScroll(
  options: import('./use-drag-scroll.types.ts').UseDragScrollOptions & {
    /** Which axis to drag-scroll along. Default `'x'`. */
    axis?: 'x' | 'y';
    getSnapPositions?: () => readonly number[];
  } = {},
): import('./use-drag-scroll.types.ts').DragScrollAttachment {
  const {
    enabled = () => true,
    snapMode = 'mandatory',
    axis = 'x',
    onPress,
    onLand,
    onMove,
    onSettle,
    getSnapPositions,
  } = options;
  const scrollProperty = axis === 'x' ? 'scrollLeft' : 'scrollTop';
  const clientSizeProperty = axis === 'x' ? 'clientWidth' : 'clientHeight';
  const clientAxisProperty = axis === 'x' ? 'clientX' : 'clientY';

  let stopNow: (() => void) | null = null;

  const attachment = (node: HTMLElement) => {
    let pointerId: number | null = null;
    let heldButtons = 0;
    let startClientPosition = 0;
    let lastClientPosition = 0;
    let target = 0;
    let virtualScroll = 0;
    let velocity = 0;
    let dragged = false;
    let rafId: number | null = null;
    let lastFrameTime = 0;
    let originalSnapType = '';
    let snapSuppressed = false;
    /** Where the scroller was when the press being followed took hold of it. */
    let startScroll = 0;
    /** Where the scroller was heading when that press stopped it. */
    let heading: number | null = null;
    /** The place a released scroller is on its way to, where it goes to one. */
    let landing: number | null = null;
    /** The caller ended this drag while the button is still held. */
    let abandoned = false;
    let dragSuppressTimer: ReturnType<typeof setTimeout> | null = null;

    function tick(now: number): void {
      const frameDeltaMs = lastFrameTime === 0 ? 16 : now - lastFrameTime;
      lastFrameTime = now;

      if (pointerId === null) {
        // Released: friction decays velocity toward zero each frame.
        velocity *= DRAG_FRICTION;
        target += velocity;
      }
      virtualScroll = damp(virtualScroll, target, DRAG_DAMPING, frameDeltaMs);
      // The position follows the target a little behind, so on the way to a place the row has
      // arrived when it is there, and not when it has slowed.
      const arrived = landing !== null && Math.abs(landing - virtualScroll) < 0.5;
      if (landing !== null && arrived) virtualScroll = landing;
      // Direct property assignment is always an immediate jump, unlike
      // `scrollTo({ behavior })` — `'smooth'` is the only standardized
      // non-default value, so there's no portable way to *force* instant via
      // the options object across browsers.
      node[scrollProperty] = virtualScroll;
      if (dragged || pointerId === null) onMove?.();

      const settled =
        pointerId === null &&
        (landing === null ? Math.abs(velocity) < DRAG_SETTLE_VELOCITY_EPSILON : arrived);
      if (settled) {
        rafId = null;
        lastFrameTime = 0;
        landing = null;
        node.removeAttribute('data-cinder-dragging');
        restoreSnapType();
        onSettle?.();
        return;
      }
      rafId = requestAnimationFrame(tick);
    }

    function startTicker(): void {
      if (rafId !== null) return;
      lastFrameTime = 0;
      rafId = requestAnimationFrame(tick);
    }

    function stopTicker(): void {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = null;
      lastFrameTime = 0;
    }

    function suppressSnapType(): void {
      // Saved once: a press during a glide would otherwise save the `none` set for it.
      if (!snapSuppressed) originalSnapType = node.style.scrollSnapType;
      snapSuppressed = true;
      node.style.scrollSnapType = 'none';
    }

    function restoreSnapType(): void {
      snapSuppressed = false;
      node.style.scrollSnapType = originalSnapType;
    }

    function suppressNextClick(): void {
      node.setAttribute('data-cinder-dragged', '');
      // Cleared on the next macrotask, after the resulting `click` — capture-phase
      // listener below reads the attribute synchronously during that event.
      if (dragSuppressTimer !== null) clearTimeout(dragSuppressTimer);
      dragSuppressTimer = setTimeout(() => {
        dragSuppressTimer = null;
        node.removeAttribute('data-cinder-dragged');
      }, 0);
    }

    // A link or an image starts the browser's own drag, which takes the pointer before the scroll
    // begins. It is made undraggable for the press: Firefox may send no `pointerup` after a
    // `dragstart` that was only prevented.
    let undraggable: (() => void)[] = [];

    function holdDraggables(from: EventTarget | null): void {
      releaseDraggables();
      for (
        let element = from instanceof Element ? from : null;
        element;
        element = element.parentElement
      ) {
        if (element === node) return;
        if (!element.matches('a[href], img')) continue;
        const held = element;
        const before = held.getAttribute('draggable');
        held.setAttribute('draggable', 'false');
        undraggable.push(() => {
          if (before === null) held.removeAttribute('draggable');
          else held.setAttribute('draggable', before);
        });
      }
    }

    function releaseDraggables(): void {
      for (const release of undraggable) release();
      undraggable = [];
    }

    function onClickCapture(event: MouseEvent): void {
      if (node.hasAttribute('data-cinder-dragged')) {
        event.preventDefault();
        event.stopPropagation();
      }
    }

    function onPointerMove(event: PointerEvent): void {
      if (event.pointerId !== pointerId) return;
      // A release the page was never told about shows as a move with no button held, and its
      // position may not be the pointer's.
      if (heldButtons !== 0 && event.buttons === 0) {
        onPointerUp(event);
        return;
      }
      if (abandoned) return;
      const clientPosition = event[clientAxisProperty];
      const dragDistance = Math.abs(clientPosition - startClientPosition);
      // Where there are places to rest, a drag of the threshold itself already goes one on.
      const isDrag = getSnapPositions
        ? dragDistance >= DRAG_THRESHOLD_PX
        : dragDistance > DRAG_THRESHOLD_PX;
      if (!dragged && isDrag) {
        dragged = true;
        node.setAttribute('data-cinder-dragging', '');
        // Captured only now: captured on the press, the click would land on the scroller and not
        // on the link or button under the pointer.
        if ('setPointerCapture' in node) node.setPointerCapture(event.pointerId);
      }
      // Read from the positions: WebKit may report no `movementX` at all.
      const movement = clientPosition - lastClientPosition;
      // Where there are places, the way to the threshold counts too: a drag ends by its distance from
      // the press, and the row stays under the pointer.
      if (dragged || !getSnapPositions) lastClientPosition = clientPosition;
      if (!dragged) return;
      // Dragging the pointer forward reveals content behind it — the scroll
      // position decreases as the finger/cursor moves in the positive direction.
      const scrollDelta = -movement;
      target += scrollDelta;
      velocity += scrollDelta;
    }

    function stopFollowing(): void {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      pointerId = null;
      releaseDraggables();
    }

    /**
     * Sends the released row to `place`. The ticker is still running and applies `velocity` to
     * `target` every frame, and `dragSnap` sizes that velocity so those additions sum to exactly the
     * distance left. Setting `target` to the place as well would go twice as far.
     */
    function goTo(place: number, places: readonly number[]): void {
      // The pointer may have gone on past the end of the row, where nothing moves.
      const within = (position: number) =>
        Math.min(Math.max(...places), Math.max(Math.min(...places), position));
      target = within(target);
      virtualScroll = within(virtualScroll);
      landing = place;
      velocity = dragSnap(place - target, DRAG_FRICTION);
      onLand?.(place);
    }

    /** Ends a press that never became a drag. */
    function letGo(): void {
      stopFollowing();
      const places = heading === null ? [] : (getSnapPositions?.() ?? []);
      const resting = heading === null ? null : snapSelect(heading, places);
      if (resting !== null) {
        goTo(resting, places);
        return;
      }
      stopTicker();
      node.removeAttribute('data-cinder-dragging');
      restoreSnapType();
    }

    // A widget that drags itself captures the pointer, often in a handler that runs after ours.
    function onGotPointerCapture(event: PointerEvent): void {
      if (event.pointerId !== pointerId || dragged || event.target === node) return;
      letGo();
    }

    function onPointerUp(event: PointerEvent): void {
      if (event.pointerId !== pointerId) return;
      if ('releasePointerCapture' in node && node.hasPointerCapture(event.pointerId)) {
        node.releasePointerCapture(event.pointerId);
      }

      if (!dragged) {
        letGo();
        return;
      }

      stopFollowing();
      suppressNextClick();
      if (abandoned) return;
      const places = getSnapPositions?.() ?? [];
      if (snapMode === 'mandatory') {
        // Back where it began, the drag was none, and the row goes where it would have without it.
        const place =
          Math.abs(target - startScroll) < DRAG_THRESHOLD_PX
            ? snapSelect(heading ?? startScroll, places)
            : landingPlace(startScroll, target, places, heading ?? startScroll);
        if (place !== null) goTo(place, places);
      } else {
        const projected = project(target, velocity, DRAG_FRICTION);
        const place = snapSelect(projected, places);
        if (place !== null && shouldSnap(place - projected, node[clientSizeProperty], snapMode)) {
          goTo(place, places);
        }
      }
      // The ticker (already running) carries the release through to settle,
      // snapped or not.
    }

    function onPointerDown(event: PointerEvent): void {
      if (event.pointerType !== 'mouse') return;
      if (!enabled()) return;
      if (event.target instanceof Element && event.target.closest(OWNS_ITS_DRAG)) return;
      const caller = onPress?.() ?? null;
      // Still ticking: a released drag has not arrived yet.
      heading = rafId === null ? caller : (landing ?? project(target, velocity, DRAG_FRICTION));
      landing = null;
      abandoned = false;
      // A scroll the caller started is held by the ticker from here, as a glide is.
      if (caller !== null) node.setAttribute('data-cinder-dragging', '');
      pointerId = event.pointerId;
      heldButtons = event.buttons;
      startClientPosition = event[clientAxisProperty];
      lastClientPosition = startClientPosition;
      startScroll = node[scrollProperty];
      target = startScroll;
      virtualScroll = startScroll;
      velocity = 0;
      dragged = false;
      suppressSnapType();
      holdDraggables(event.target);
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerUp);
      startTicker();
    }

    stopNow = () => {
      if (rafId === null) return;
      stopTicker();
      heading = null;
      landing = null;
      node.removeAttribute('data-cinder-dragging');
      restoreSnapType();
      if (pointerId === null) return;
      // A drag still held is followed to its release, which must not click what is under it.
      if (dragged) abandoned = true;
      else stopFollowing();
    };

    // Selected text is dragged the same way.
    function onDragStart(event: DragEvent): void {
      if (pointerId !== null) event.preventDefault();
    }

    node.addEventListener('dragstart', onDragStart);
    node.addEventListener('pointerdown', onPointerDown);
    node.addEventListener('gotpointercapture', onGotPointerCapture);
    node.addEventListener('click', onClickCapture, { capture: true });

    return () => {
      node.removeEventListener('dragstart', onDragStart);
      node.removeEventListener('pointerdown', onPointerDown);
      node.removeEventListener('gotpointercapture', onGotPointerCapture);
      node.removeEventListener('click', onClickCapture, { capture: true });
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      stopTicker();
      releaseDraggables();
      if (dragSuppressTimer !== null) clearTimeout(dragSuppressTimer);
      stopNow = null;
    };
  };
  return Object.assign(attachment, { stop: () => stopNow?.() });
}
