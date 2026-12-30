import {
  DRAG_DAMPING,
  DRAG_FRICTION,
  DRAG_SETTLE_VELOCITY_EPSILON,
  damp,
  project,
  reachableSnapPositions,
  shouldSnap,
  snapSelect,
} from './drag-scroll-physics.ts';

const DRAG_THRESHOLD_PX = 10;
/** The release speed is read from the moves of this last stretch; a pointer that rested has none. */
const RELEASE_WINDOW_MS = 100;
const FRAME_MS = 16;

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
 * - A glide: a press stops it. Let go, or taken from inside, without a drag, the row goes on to the
 *   place it was heading for, where there are places to rest.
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
 * content). Omit it for a non-snapping scroller — momentum still applies,
 * it just coasts to a natural stop instead of snapping.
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
    onSettle,
    getSnapPositions,
  } = options;
  const scrollProperty = axis === 'x' ? 'scrollLeft' : 'scrollTop';
  const clientSizeProperty = axis === 'x' ? 'clientWidth' : 'clientHeight';
  const clientAxisProperty = axis === 'x' ? 'clientX' : 'clientY';

  return (node: HTMLElement) => {
    let pointerId: number | null = null;
    let heldButtons = 0;
    let startClientPosition = 0;
    let startScroll = 0;
    let samples: { time: number; position: number }[] = [];
    let lastClientPosition = 0;
    let target = 0;
    let virtualScroll = 0;
    let velocity = 0;
    let dragged = false;
    let rafId: number | null = null;
    let lastFrameTime = 0;
    let originalSnapType = '';
    let snapSuppressed = false;
    /** Where a released drag was heading when the press being followed stopped it. */
    let stoppedGlide: number | null = null;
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
      // Direct property assignment is always an immediate jump, unlike
      // `scrollTo({ behavior })` — `'smooth'` is the only standardized
      // non-default value, so there's no portable way to *force* instant via
      // the options object across browsers.
      node[scrollProperty] = virtualScroll;

      const settled =
        pointerId === null &&
        Math.abs(velocity) < DRAG_SETTLE_VELOCITY_EPSILON &&
        Math.abs(target - virtualScroll) < 0.5;
      if (settled) {
        node[scrollProperty] = target;
        rafId = null;
        lastFrameTime = 0;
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
      const clientPosition = event[clientAxisProperty];
      const dragDistance = clientPosition - startClientPosition;
      if (!dragged && Math.abs(dragDistance) > DRAG_THRESHOLD_PX) {
        dragged = true;
        node.setAttribute('data-cinder-dragging', '');
        // Captured only now: captured on the press, the click would land on the scroller and not
        // on the link or button under the pointer.
        if ('setPointerCapture' in node) node.setPointerCapture(event.pointerId);
      }
      // Read from the positions: WebKit may report no `movementX` at all.
      const movement = clientPosition - lastClientPosition;
      lastClientPosition = clientPosition;
      samples = [
        ...recentSamples(event.timeStamp),
        { time: event.timeStamp, position: clientPosition },
      ];
      if (!dragged) return;
      // Dragging the pointer forward reveals content behind it — the scroll
      // position decreases as the finger/cursor moves in the positive direction.
      const scrollDelta = -movement;
      target += scrollDelta;
    }

    function recentSamples(now: number): typeof samples {
      return samples.filter((sample) => now - sample.time <= RELEASE_WINDOW_MS);
    }

    /** Scroll pixels per frame over the last moves before `now`. */
    function releaseVelocity(now: number): number {
      const recent = recentSamples(now);
      const first = recent[0];
      const last = recent.at(-1);
      if (!first || !last) return 0;
      const elapsed = Math.max(FRAME_MS, last.time - first.time);
      return ((first.position - last.position) / elapsed) * FRAME_MS;
    }

    /** Sends a released drag to where it lands, or leaves it to coast where nothing snaps. */
    function land(speed: number): void {
      velocity = speed;
      const snapPositions = getSnapPositions?.() ?? [];
      const projected = project(target, speed, DRAG_FRICTION);
      const viewSize = node[clientSizeProperty];
      const landing = snapSelect(
        projected,
        reachableSnapPositions(snapPositions, startScroll, viewSize),
      );
      if (landing === null || !shouldSnap(landing - projected, viewSize, snapMode)) return;
      // Eased there by the damping alone, which arrives in a fraction of a second.
      target = landing;
      velocity = 0;
    }

    function stopFollowing(): void {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      pointerId = null;
      releaseDraggables();
    }

    /** Ends a press that never became a drag. */
    function letGo(): void {
      stopFollowing();
      const heading = stoppedGlide;
      const snapPositions = heading === null ? [] : (getSnapPositions?.() ?? []);
      const resting = heading === null ? null : snapSelect(heading, snapPositions);
      if (resting !== null) {
        // The ticker is still running, and settles the row there.
        target = resting;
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
      land(releaseVelocity(event.timeStamp));
      // The ticker (already running) carries the release through to settle.
    }

    function onPointerDown(event: PointerEvent): void {
      if (event.pointerType !== 'mouse') return;
      if (!enabled()) return;
      if (event.target instanceof Element && event.target.closest(OWNS_ITS_DRAG)) return;
      // Still ticking: a released drag has not arrived yet.
      if (rafId === null) stoppedGlide = null;
      else stoppedGlide = velocity === 0 ? target : project(target, velocity, DRAG_FRICTION);
      pointerId = event.pointerId;
      heldButtons = event.buttons;
      startClientPosition = event[clientAxisProperty];
      lastClientPosition = startClientPosition;
      startScroll = node[scrollProperty];
      samples = [{ time: event.timeStamp, position: startClientPosition }];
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
    };
  };
}
