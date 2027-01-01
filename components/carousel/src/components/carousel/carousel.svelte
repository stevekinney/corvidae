<script lang="ts" module>
  export type {
    CarouselControlLabel,
    CarouselProps,
    CarouselSlide,
    CarouselSlideContent,
    CarouselSlideContext,
  } from './carousel.types.ts';
</script>

<script lang="ts" generics="TSlide extends CarouselSlide = CarouselSlide">
  import ChevronLeft from '@lucide/svelte/icons/chevron-left';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import { onDestroy, onMount, untrack } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import Tooltip from '@lostgradient/tooltip/components/tooltip/tooltip.svelte';

  import {
    isRightToLeftElement,
    observeTextDirection,
  } from '@lostgradient/foundation/_internal/text-direction.ts';
  import { UNHYDRATED_ATTRIBUTE } from '@lostgradient/foundation/_internal/unhydrated-element.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import { useDragScroll } from '@lostgradient/foundation/utilities/use-drag-scroll.svelte.ts';
  import { useFinePointer } from '@lostgradient/foundation/utilities/use-fine-pointer.svelte.ts';
  import { useReducedMotion } from '@lostgradient/foundation/utilities/use-reduced-motion.svelte.ts';
  import { useResizeObserver } from '@lostgradient/foundation/utilities/use-resize-observer.svelte.ts';
  import type { CarouselProps, CarouselSlide } from './carousel.types.ts';
  import { isAtSlide, nearestSlide, readSlideRow, slidesInView } from './slide-places.ts';
  import type { SlideRow } from './slide-places.ts';
  import './carousel.css';

  const reducedMotion = useReducedMotion();
  const finePointer = useFinePointer();
  const descriptionId = $props.id();

  let {
    slides,
    activeIndex = $bindable(0),
    autoplay = false,
    autoplayInterval = 5000,
    loop = false,
    label = 'Carousel',
    description,
    controlLabels,
    indicators,
    indicatorLimit = 8,
    slidesPerView = 1,
    gap,
    align = 'start',
    onActiveIndexChange,
    slide: slideSnippet,
    class: className,
    onkeydown: consumerOnKeydown,
    onmouseenter: consumerOnMouseEnter,
    onmouseleave: consumerOnMouseLeave,
    onfocusin: consumerOnFocusIn,
    onfocusout: consumerOnFocusOut,
    ...rest
  }: CarouselProps<TSlide> = $props();

  // Replaces six separately-coordinated flags (isInteracting, isNativeScrolling,
  // isAutoplayTransitioning, programmaticTarget, deferredExternalIndex,
  // internalActiveIndexUpdate) with one mutually-exclusive state. 'user' covers
  // touch/wheel input that's actually moving the track (not merely a pointer
  // held down); 'programmatic' covers a scroll this component initiated itself.
  type CarouselMotionSource = 'touch' | 'wheel' | 'drag';
  // A programmatic 'drag' is the glide after one, to the slide it landed on.
  type CarouselProgrammaticSource = 'keyboard' | 'control' | 'autoplay' | 'external' | 'drag';
  type CarouselMotion =
    | { kind: 'idle' }
    | { kind: 'user'; source: CarouselMotionSource }
    | { kind: 'programmatic'; target: number; source: CarouselProgrammaticSource };

  let isHovered = $state(false);
  let userPaused = $state(false);
  let motion = $state<CarouselMotion>({ kind: 'idle' });
  // `motion = {...}` always writes a fresh object, so an unconditional
  // reassignment defeats Svelte's same-value skip (unlike the primitive
  // flags this replaces) and can re-trigger an effect that both reads and
  // writes it every run. Only assign when the value actually changed.
  function setMotion(next: CarouselMotion): void {
    const unchanged =
      motion.kind === next.kind &&
      (motion.kind !== 'programmatic' ||
        (next.kind === 'programmatic' &&
          motion.target === next.target &&
          motion.source === next.source)) &&
      (motion.kind !== 'user' || (next.kind === 'user' && motion.source === next.source));
    if (!unchanged) motion = next;
  }
  /** The row is gliding to a slide after a drag, moved by `dragScroll` and not by the browser. */
  const isGliding = $derived(motion.kind === 'programmatic' && motion.source === 'drag');
  let settledIndex = $state(
    untrack(() => (slides.length < 1 ? 0 : Math.max(0, Math.min(slides.length - 1, activeIndex)))),
  );
  // Mirrors the nearest slide on every scroll frame during 'user' motion, for
  // cosmetic dot/aria-current styling only. `activeIndex` itself only writes
  // back once the gesture settles — see `handleSettle`.
  let visualIndex = $state(untrack(() => settledIndex));
  let viewportElement = $state<HTMLElement | null>(null);
  /** False in the server HTML and until mount, where every slide is served to be scrolled to. */
  let mounted = $state(false);
  /**
   * The slides in view at rest, and on each frame of a mouse drag. Through any other move it stays
   * as it was when the move began. `null` until the row has been laid out.
   */
  let seenSlides = $state.raw<readonly number[] | null>(null);
  /** The slides fully in view where the row rests, or will at the end of a move of its own. */
  let wholeSlides = $state.raw<readonly number[]>([]);
  /** Whether the move the row is making by itself has begun to show, and where it set off from. */
  let moving = false;
  let setOffFrom = 0;
  /** The row has just come to rest, and its last scroll event may still be on its way. */
  let arrived = false;
  /** Where a finger, a pen or a press on a slide's own control is holding a move of the row's. */
  let heldAt: number | null = null;
  let holdFrame: number | null = null;
  let stillFrame: number | null = null;
  /** The row came to rest while a finger was still on it, so nothing has settled it. */
  let endedUnderFinger = false;
  const activePointerIds = new SvelteSet<number>();
  let nativeScrollEndTimer: ReturnType<typeof setTimeout> | null = null;
  let scrollFrame: number | null = null;
  let cachedViewportInlineSize = 0;
  let rotationPointerPaused: boolean | null = null;

  const clampedLength = $derived(slides.length);
  const initialSlideId = untrack(
    () => slides[Math.max(0, Math.min(slides.length - 1, activeIndex))]?.id ?? slides[0]?.id,
  );
  const initialSlideIndex = $derived(
    slides.length < 1
      ? 0
      : Math.max(
          0,
          slides.findIndex((slide) => slide.id === initialSlideId),
        ),
  );
  const currentIndex = $derived.by(() => {
    if (clampedLength < 1) return 0;
    return Math.max(0, Math.min(clampedLength - 1, activeIndex));
  });
  // Snapshotted at the moment a 'user' gesture begins; compared at settle to
  // detect a parent-driven `activeIndex` change that landed mid-gesture, which
  // wins over wherever the finger physically settled (see `handleSettle`).
  let observedActiveIndex = untrack(() => currentIndex);
  const displayIndex = $derived(motion.kind === 'user' ? visualIndex : currentIndex);
  const slideIdentity = $derived(slides.map((slide) => slide.id).join('\u0000'));
  let previousSlideIdentity = untrack(() => slideIdentity);

  $effect(() => {
    if (clampedLength < 1) {
      if (activeIndex !== 0) activeIndex = 0;
      return;
    }
    const normalizedIndex = Math.max(0, Math.min(clampedLength - 1, activeIndex));
    if (activeIndex !== normalizedIndex) activeIndex = normalizedIndex;
  });

  const shouldAutoplay = $derived(
    autoplay &&
      clampedLength > 1 &&
      autoplayInterval > 0 &&
      !reducedMotion.current &&
      !isHovered &&
      activePointerIds.size === 0 &&
      motion.kind !== 'user' &&
      !userPaused,
  );
  // `slidesPerView` above 1 makes more than one slide active/interactive at
  // once: a range counted from the current slide (currentIndex .. currentIndex
  // + n - 1), which needs no layout, and once laid out every slide fully in view
  // (`wholeSlides`), so the one beside the last is usable too. `'auto'` can't be
  // counted in advance, so its range is the current slide alone.
  const isMultiView = $derived(slidesPerView !== 1);
  const visibleRangeSize = $derived(
    typeof slidesPerView === 'number' ? Math.max(1, Math.ceil(slidesPerView)) : 1,
  );
  const rangeEnd = $derived(Math.min(clampedLength - 1, currentIndex + visibleRangeSize - 1));
  function isSlideInRange(index: number): boolean {
    return isInRangeOfAnchor(index, currentIndex);
  }
  // With `'auto'` the number of slides in view is the row's to decide, so none is put away: every
  // slide stays drawn and usable, and the row keeps the height of its tallest.
  const collapses = $derived(mounted && slidesPerView !== 'auto');
  function isSlideActive(index: number): boolean {
    return isSlideInRange(index) || (isMultiView && wholeSlides.includes(index));
  }
  function isSlideHidden(index: number): boolean {
    return collapses && !isSlideActive(index);
  }
  // slidesPerView > 1 rotates a partial-width slide across the wrap boundary,
  // leaving a visible gap — unsupported in v1 (see the devWarn effect below).
  const effectiveLoop = $derived(loop && !isMultiView);
  const resolvedSlideSize = $derived.by(() => {
    if (!isMultiView) return undefined;
    if (slidesPerView === 'auto') return 'auto';
    // Several slides to a row share the width only while each stays readable: on a phone,
    // 2.5 slides would be 120px cards with their words cut mid-letter, so a slide never falls
    // below 16rem (or the whole row, when the row is narrower), and the row shows fewer slides.
    // The row's width is read as `100cqi` (the viewport is an inline-size container), not `100%`:
    // a percentage in a flex item's basis resolved to the 16rem floor on a 243px row (a slide
    // wider than the row, with dead space beside it) while the container unit is the row itself.
    const rowWidth = slidesPerView > 1 ? '100cqi' : '100%';
    const share = `calc((${rowWidth} - (${slidesPerView} - 1) * var(--cinder-carousel-gap, var(--cinder-space-3))) / ${slidesPerView})`;
    // The floor also leaves the next slide's edge in view: on a 276px row a bare 16rem slide left
    // 20px of dead space and no hint of more, so the floor is the smaller of 16rem and the row less
    // a 3rem peek.
    return slidesPerView > 1 ? `max(${share}, min(calc(${rowWidth} - 3rem), 16rem))` : share;
  });

  $effect(() => {
    if (loop && isMultiView) {
      devWarn(
        '[cinder/Carousel] `loop` is not supported with `slidesPerView` greater than 1 yet; `loop` is being ignored.',
      );
    }
  });

  const liveAnnouncement = $derived.by(() => {
    if (!slides[currentIndex]) return '';
    if (rangeEnd > currentIndex) {
      return `Slides ${currentIndex + 1}–${rangeEnd + 1} of ${clampedLength}`;
    }
    return `Slide ${currentIndex + 1} of ${clampedLength}: ${slides[currentIndex].label}`;
  });
  const isAtStart = $derived(!effectiveLoop && currentIndex === 0);
  const isAtEnd = $derived(!effectiveLoop && rangeEnd === clampedLength - 1);
  const resolvedIndicators = $derived(
    indicators ?? (clampedLength > indicatorLimit ? 'counter' : 'dots'),
  );
  // Previous and Next are chevrons; their words are each button's name and its tooltip.
  const previousLabel = $derived(controlLabels?.previous ?? 'Previous');
  const nextLabel = $derived(controlLabels?.next ?? 'Next');

  $effect(() => {
    if (!shouldAutoplay) return;
    const timer = setInterval(() => {
      if (clampedLength < 2) return;
      goNext('autoplay');
    }, autoplayInterval);
    return () => clearInterval(timer);
  });

  function goTo(index: number, immediate = false, source: CarouselProgrammaticSource = 'control') {
    if (clampedLength < 1) return;
    const nextIndex = effectiveLoop
      ? ((index % clampedLength) + clampedLength) % clampedLength
      : Math.max(0, Math.min(clampedLength - 1, index));
    if (motion.kind === 'programmatic' && viewportElement !== null) {
      settledIndex = nearestSlide(readSlideRow(viewportElement, align), currentIndex);
    }
    const changed = nextIndex !== activeIndex;
    activeIndex = nextIndex;
    scrollToActiveSlide(immediate ? 'auto' : undefined, source);
    if (changed) {
      const slide = slides[nextIndex];
      if (slide) onActiveIndexChange?.(nextIndex, slide);
    }
  }

  function goPrevious(source: CarouselProgrammaticSource = 'control') {
    const nextIndex = (currentIndex - 1 + clampedLength) % clampedLength;
    const physicalDistance = Math.abs(
      initialSlideOrder(nextIndex) - initialSlideOrder(currentIndex),
    );
    goTo(currentIndex - 1, clampedLength > 2 && physicalDistance > 1, source);
  }

  function goNext(source: CarouselProgrammaticSource = 'control') {
    const nextIndex = (currentIndex + 1) % clampedLength;
    const physicalDistance = Math.abs(
      initialSlideOrder(nextIndex) - initialSlideOrder(currentIndex),
    );
    goTo(currentIndex + 1, clampedLength > 2 && physicalDistance > 1, source);
  }

  function onKeydown(event: KeyboardEvent) {
    consumerOnKeydown?.(event as KeyboardEvent & { currentTarget: EventTarget & HTMLElement });
    if (event.defaultPrevented) return;
    if (clampedLength < 2) return;
    if (!shouldHandleCarouselShortcut(event)) return;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      focusCarouselRoot(event, Math.max(0, currentIndex - 1));
      goPrevious('keyboard');
      return;
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      focusCarouselRoot(event, Math.min(clampedLength - 1, currentIndex + 1));
      goNext('keyboard');
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      focusCarouselRoot(event, 0);
      goTo(0, undefined, 'keyboard');
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      focusCarouselRoot(event, clampedLength - 1);
      goTo(clampedLength - 1, undefined, 'keyboard');
    }
  }

  function shouldHandleCarouselShortcut(event: KeyboardEvent): boolean {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return false;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
    const root = event.currentTarget;
    if (!(root instanceof HTMLElement)) return false;
    const target = event.target;
    if (target === root || target === viewportElement) return true;
    if (!(target instanceof Element) || !root.contains(target)) return false;
    if (isEditableKeyTarget(target)) return false;
    if (isCarouselOwnedControl(target)) return true;
    return !isNestedKeyboardWidget(target);
  }

  function isEditableKeyTarget(target: Element): boolean {
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement
    ) {
      return true;
    }
    if (target instanceof HTMLElement && target.isContentEditable) return true;
    return target.closest('[contenteditable]:not([contenteditable="false"])') !== null;
  }

  function isCarouselOwnedControl(target: Element): boolean {
    return target.closest('.cinder-carousel__control, .cinder-carousel__dot') !== null;
  }

  function isNestedKeyboardWidget(target: Element): boolean {
    const widget = target.closest(
      'summary, button, input, select, textarea, [role="button"], [role="checkbox"], [role="combobox"], [role="grid"], [role="listbox"], [role="menu"], [role="menubar"], [role="menuitem"], [role="option"], [role="radio"], [role="scrollbar"], [role="searchbox"], [role="slider"], [role="spinbutton"], [role="switch"], [role="tab"], [role="textbox"], [role="tree"], [tabindex]:not([tabindex="-1"])',
    );
    return widget !== null && widget !== viewportElement;
  }

  /** The slide that holds `target`, by index, or -1. */
  function slideHolding(target: EventTarget | null): number {
    if (viewportElement === null || !(target instanceof Node)) return -1;
    return [...viewportElement.children].findIndex((slide) => slide.contains(target));
  }

  /** Whether a slide can still be used once the row rests on the one at `anchor`. */
  function staysActive(index: number, anchor: number): boolean {
    if (isInRangeOfAnchor(index, anchor)) return true;
    if (!isMultiView || viewportElement === null) return false;
    const view = slidesInView(readSlideRow(viewportElement, align), anchor);
    return view?.whole.includes(index) ?? false;
  }

  /** Takes the focus out of the current slide, and out of one that the row going to `next` puts away. */
  function focusCarouselRoot(event: KeyboardEvent, next: number): void {
    const root = event.currentTarget;
    const holding = slideHolding(event.target);
    if (!(root instanceof HTMLElement) || holding < 0) return;
    if (holding === currentIndex || !staysActive(holding, next)) root.focus();
  }

  function onMouseEnter(event: MouseEvent) {
    consumerOnMouseEnter?.(event as MouseEvent & { currentTarget: EventTarget & HTMLElement });
    isHovered = true;
  }

  function onMouseLeave(event: MouseEvent) {
    consumerOnMouseLeave?.(event as MouseEvent & { currentTarget: EventTarget & HTMLElement });
    isHovered = false;
  }

  function onFocusIn(event: FocusEvent) {
    consumerOnFocusIn?.(event as FocusEvent & { currentTarget: EventTarget & HTMLElement });
    if (
      event.relatedTarget instanceof Node &&
      event.currentTarget instanceof HTMLElement &&
      event.currentTarget.contains(event.relatedTarget)
    ) {
      return;
    }
    if (autoplay) userPaused = true;
  }

  function onFocusOut(event: FocusEvent) {
    consumerOnFocusOut?.(event as FocusEvent & { currentTarget: EventTarget & HTMLElement });
  }

  function onRotationControlPointerDown(event: PointerEvent): void {
    // Preserve the action before pointer focus pauses rotation in any browser.
    rotationPointerPaused = event.button === 0 ? !userPaused : null;
  }

  function onRotationControlPointerCancel(): void {
    rotationPointerPaused = null;
  }

  function onRotationControlClick(event: MouseEvent): void {
    // Keyboard activation has no pointer action, including after a canceled press.
    userPaused =
      event.detail > 0 && rotationPointerPaused !== null ? rotationPointerPaused : !userPaused;
    rotationPointerPaused = null;
  }

  function initialSlideOrder(index: number): number {
    if (slides.length < 1) return 0;
    return (index - initialSlideIndex + slides.length) % slides.length;
  }

  /**
   * The place in the served row, counted from one, of a slide after the second in the first view.
   * The styles leave it out of the row's height where the row is too narrow to show it. From the
   * seventh on, which takes a row 1600 pixels wide, they share one limit.
   */
  function servedPlace(index: number): number | undefined {
    const place = initialSlideOrder(index) + 1;
    return !mounted && place > 2 && place <= visibleRangeSize ? Math.min(7, place) : undefined;
  }

  function isInRangeOfAnchor(index: number, anchor: number): boolean {
    const end = Math.min(clampedLength - 1, anchor + visibleRangeSize - 1);
    return index >= anchor && index <= end;
  }

  function isInteractionLayoutSlide(index: number): boolean {
    if (seenSlides !== null) {
      if (seenSlides.includes(index)) return true;
      // At rest, through a mouse drag and through its glide the slides in view, and no others, set
      // the row's height.
      if (motion.kind === 'idle' || motion.source === 'drag') return false;
    }
    if (isInRangeOfAnchor(index, currentIndex) || isInRangeOfAnchor(index, settledIndex))
      return true;
    // Widen the layout window only once a pan or programmatic transition is
    // actually moving the track (motion.kind !== 'idle'), not merely because
    // a touch/pen pointer is down. A tap that never causes a scroll event —
    // including tapping the active slide's own link — must not pop a taller
    // neighbor's height in and back out.
    if (motion.kind === 'idle') return false;
    const currentOrder = initialSlideOrder(currentIndex);
    const settledOrder = initialSlideOrder(settledIndex);
    const lowerBound = Math.max(0, Math.min(currentOrder, settledOrder) - 1);
    const upperBound = Math.min(clampedLength - 1, Math.max(currentOrder, settledOrder) + 1);
    const slideOrder = initialSlideOrder(index);
    return slideOrder >= lowerBound && slideOrder <= upperBound;
  }

  /** Notes what is in view where the row is now. */
  function noteSeenSlides(row: SlideRow): void {
    const seen = slidesInView(row)?.seen ?? null;
    if (String(seen) !== String(seenSlides)) seenSlides = seen;
  }

  /** Notes what can be used where the row is at rest, or will be, on the slide at `index`. */
  function noteWholeSlides(row: SlideRow, index: number): void {
    const whole = slidesInView(row, index)?.whole ?? [];
    if (String(whole) !== String(wholeSlides)) wholeSlides = whole;
  }

  /** Keeps focus out of a slide that turns inert with the row on, or going to, the one at `index`. */
  function keepFocusInRow(index: number): void {
    const holding = collapses ? slideHolding(document.activeElement) : -1;
    if (holding >= 0 && !staysActive(holding, index)) viewportElement?.focus();
  }

  /** The row is at rest on the slide at `index`, the current one. */
  function restAt(row: SlideRow, index: number): void {
    keepFocusInRow(index);
    settledIndex = index;
    noteSeenSlides(row);
    noteWholeSlides(row, index);
  }

  function scrollToActiveSlide(
    behavior?: ScrollBehavior,
    source: CarouselProgrammaticSource = 'external',
  ): void {
    const viewport = viewportElement;
    if (viewport === null) return;
    const row = readSlideRow(viewport, align);
    const slide = row.slides[currentIndex];
    if (slide === undefined || row.size === 0 || slide.size === 0) return;
    if (isAtSlide(row, currentIndex)) {
      // A move to another slide has begun and not shown yet, as when a key is followed at once by
      // its opposite.
      if (motion.kind === 'programmatic' && motion.target !== currentIndex) {
        cancelScroll(viewport, slide.place, row.slides[motion.target]?.place ?? slide.place);
        // The scroll event of that is not a person's.
        arrived = true;
      }
      dragScroll.stop();
      setMotion({ kind: 'idle' });
      untrack(() => restAt(row, currentIndex));
      return;
    }
    moving = false;
    setOffFrom = viewport.scrollLeft;
    arrived = false;
    untrack(() => {
      noteSeenSlides(row);
      noteWholeSlides(row, currentIndex);
    });
    setMotion({ kind: 'programmatic', target: currentIndex, source });
    if (typeof viewport.scrollTo === 'function') {
      viewport.scrollTo({
        left: slide.place,
        behavior: behavior ?? (reducedMotion.current ? 'auto' : 'smooth'),
      });
    } else {
      viewport.scrollLeft = slide.place;
    }
    // After the scroll has begun: `stop` lets the browser snap again, and Chromium jumps a row that
    // is between places to the nearest one unless a scroll is under way.
    dragScroll.stop();
  }

  /**
   * Ends a smooth scroll to `toward` at `place`, where the row still is. Told only to be there, the
   * row goes on, so it is first moved by a pixel, the way it was going: there it has room.
   */
  function cancelScroll(viewport: HTMLElement, place: number, toward: number): void {
    const { scrollSnapType } = viewport.style;
    viewport.style.scrollSnapType = 'none';
    viewport.scrollLeft = place + Math.sign(toward - place);
    viewport.scrollLeft = place;
    viewport.style.scrollSnapType = scrollSnapType;
  }

  /**
   * Holds a move of the row's own where it is, while a finger or a pen rests on it. On every frame:
   * told once, Firefox goes on with its smooth scroll and Chromium may still take a last step of it.
   */
  function hold(viewport: HTMLElement): void {
    const at = viewport.scrollLeft;
    // The glide after a drag is a move of the row's own too.
    dragScroll.stop();
    const keep = () => {
      if (viewport.scrollLeft !== at) viewport.scrollLeft = at;
      holdFrame = requestAnimationFrame(keep);
    };
    stopHolding();
    heldAt = at;
    viewport.style.scrollSnapType = 'none';
    viewport.scrollLeft = at + (at > 0 ? -1 : 1);
    keep();
    noteSeenSlides(readSlideRow(viewport, align));
  }

  /** Leaves the row to the finger, which the browser has taken for a pan or a scroll of the page. */
  function stopHolding(): void {
    if (holdFrame !== null) cancelAnimationFrame(holdFrame);
    holdFrame = null;
  }

  /** Lets the browser snap the row again, as it does through a pan. */
  function endHold(): void {
    stopHolding();
    heldAt = null;
    if (viewportElement !== null) viewportElement.style.scrollSnapType = '';
  }

  /** The finger that held the row left without moving it, so the row goes on to its slide. */
  function resumeHeldMove(): void {
    scrollToActiveSlide();
    endHold();
  }

  const observeViewport = useResizeObserver((entries) => {
    const entry = entries[0];
    if (!entry) return;
    const borderBoxSize = Array.isArray(entry.borderBoxSize)
      ? entry.borderBoxSize[0]
      : entry.borderBoxSize;
    const inlineSize = borderBoxSize?.inlineSize ?? entry.contentRect.width;
    if (inlineSize <= 0) {
      cachedViewportInlineSize = inlineSize;
      return;
    }
    if (inlineSize === cachedViewportInlineSize) return;
    cachedViewportInlineSize = inlineSize;
    if (activePointerIds.size === 0 && motion.kind !== 'user') {
      scrollToActiveSlide('auto');
    }
  });

  function getSlidePlaces(): number[] {
    if (viewportElement === null) return [];
    return readSlideRow(viewportElement, align).slides.map((slide) => slide.place);
  }

  /**
   * A mouse press takes hold of the row. A move it was making by itself ends here, and becomes the
   * person's: let go without a drag, it goes on to the place returned.
   */
  function onMousePress(): number | null {
    arrived = false;
    // A drag may be let go before a frame is drawn. Only what the page chooses from here on wins.
    if (motion.kind !== 'user') observedActiveIndex = currentIndex;
    if (motion.kind !== 'programmatic' || viewportElement === null) return null;
    const row = readSlideRow(viewportElement, align);
    const place = row.slides[motion.target]?.place ?? null;
    beginMouseDrag();
    noteSeenSlides(row);
    return place;
  }

  function beginMouseDrag(): void {
    if (motion.kind !== 'user') observedActiveIndex = currentIndex;
    setMotion({ kind: 'user', source: 'drag' });
    visualIndex = currentIndex;
  }

  /** Runs in the frame that moves the row, so what comes into view is drawn in that same frame. */
  function onMouseDragMove(): void {
    if (viewportElement === null) return;
    const row = readSlideRow(viewportElement, align);
    noteSeenSlides(row);
    if (isGliding) return;
    if (motion.kind !== 'user' || motion.source !== 'drag') beginMouseDrag();
    visualIndex = nearestSlide(row, currentIndex);
  }

  /**
   * The row was let go and glides to `place`. The slide there is the current one from here on, as
   * after Next, so it can be used on the way.
   */
  function onMouseDragLand(place: number): void {
    if (viewportElement === null) return;
    // The page chose a slide while the mouse held the row. That is the later wish, so it wins.
    if (currentIndex !== observedActiveIndex) {
      scrollToActiveSlide();
      return;
    }
    const row = readSlideRow(viewportElement, align);
    const landed = row.slides.map((slide) => ({ ...slide, away: slide.place - place }));
    const index = nearestSlide({ ...row, slides: landed }, currentIndex);
    arrived = false;
    moving = true;
    setMotion({ kind: 'programmatic', target: index, source: 'drag' });
    keepFocusInRow(index);
    noteWholeSlides(row, index);
    makeCurrent(index);
    observedActiveIndex = index;
  }

  function onMouseDragSettle(): void {
    arrived = true;
    handleSettle(true);
  }

  // Fine-pointer (mouse) drag-to-scroll. Touch/pen are unaffected — they
  // already pan the native scroller directly (see `onPointerDown` below).
  // Reduced motion disables the engine entirely rather than just shortening
  // durations: the glide to a slide is exactly the inertial motion that
  // preference is about, and native scrolling with CSS snap stays fully
  // usable without it.
  const dragScroll = useDragScroll({
    enabled: () => finePointer.current && !reducedMotion.current,
    getSnapPositions: getSlidePlaces,
    onPress: onMousePress,
    onLand: onMouseDragLand,
    onMove: onMouseDragMove,
    onSettle: onMouseDragSettle,
  });

  function removePointerEndListeners(): void {
    if (typeof window === 'undefined') return;
    window.removeEventListener('pointerup', finishPointerInteraction);
    window.removeEventListener('pointercancel', finishPointerInteraction);
  }

  /**
   * The browser took a finger, to pan the row or to scroll the page. No time says which, or when the
   * finger leaves, so nothing settles before that. Listened for on what was touched: the event does
   * not reach the window from an element that has gone.
   */
  function awaitLift(touched: EventTarget): void {
    const from = viewportElement?.scrollLeft;
    const lifted = () => {
      touched.removeEventListener('touchend', lifted);
      touched.removeEventListener('touchcancel', lifted);
      // A row that was panned settles as its scroll ends.
      if (heldAt !== null || viewportElement?.scrollLeft === from) scheduleFallbackSettle();
    };
    touched.addEventListener('touchend', lifted);
    touched.addEventListener('touchcancel', lifted);
  }

  function finishPointerInteraction(event: PointerEvent): void {
    if (event.type === 'pointercancel') {
      stopHolding();
      // A cancelled gesture still needs a settle grace period before autoplay
      // resumes, even if no scroll event ever fired — which also means no
      // `scrollend` will ever fire, so this can't defer to the native path
      // the way a real scroll can.
      if (motion.kind !== 'user') observedActiveIndex = currentIndex;
      setMotion({ kind: 'user', source: 'touch' });
      // A pen sends no touch events, so it is given the grace period alone.
      if (event.pointerType === 'touch' && event.target !== null) awaitLift(event.target);
      else scheduleFallbackSettle();
    }
    activePointerIds.delete(event.pointerId);
    if (activePointerIds.size > 0) return;
    removePointerEndListeners();
    if (event.type === 'pointercancel') return;
    if (heldAt !== null) {
      resumeHeldMove();
      return;
    }
    if (motion.kind !== 'user') return;
    if (endedUnderFinger) scheduleFallbackSettle();
    else scheduleNativeScrollEnd();
  }

  function clearFallbackSettle(): void {
    if (nativeScrollEndTimer !== null) clearTimeout(nativeScrollEndTimer);
    nativeScrollEndTimer = null;
  }

  /** Makes the slide the person moved the row to the current one. */
  function makeCurrent(index: number): void {
    visualIndex = index;
    if (index === currentIndex || index >= clampedLength) return;
    if (slidesPerView !== 'auto') transferFocusFromOutgoingSlide();
    activeIndex = index;
    const slide = slides[index];
    if (slide) onActiveIndexChange?.(index, slide);
  }

  function handleSettle(force = false): void {
    clearFallbackSettle();
    if (activePointerIds.size > 0) {
      endedUnderFinger = true;
      return;
    }
    // A mouse drag moves the row by setting its position, and each step ends a scroll of its own.
    // Nothing is settled until the drag is, which says so itself.
    if (viewportElement?.hasAttribute('data-cinder-dragging')) return;
    if (!force && motion.kind !== 'user') return;
    if (heldAt !== null) {
      // The browser took the touch for something else, such as scrolling the page.
      resumeHeldMove();
      return;
    }
    setMotion({ kind: 'idle' });
    if (viewportElement === null) return;

    if (currentIndex !== observedActiveIndex) {
      // An external `activeIndex` update landed mid-gesture; it wins over
      // wherever the finger physically settled, since it reflects a more
      // recent, deliberate change than the in-flight drag.
      settledIndex = currentIndex;
      visualIndex = currentIndex;
      scrollToActiveSlide('auto');
      return;
    }

    const row = readSlideRow(viewportElement, align);
    const nextIndex = nearestSlide(row, currentIndex);
    restAt(row, nextIndex);
    makeCurrent(nextIndex);
  }

  /**
   * A native `scrollend`. A move of the row's own ends at its slide. One that ended elsewhere was
   * taken over, by a script that scrolls the row, and settles like any other scroll. The event may
   * also belong to the scroll before the move, such as the last step of a drag's glide, and come late
   * enough for the move to have begun, so the row must hold still first. Counted in frames and not in
   * time: a busy page may paint nothing for a quarter of a second in the middle of a move, but a
   * moving row holds still for two painted frames at most.
   */
  function onScrollEnd(viewport: HTMLElement): void {
    if (motion.kind !== 'programmatic') {
      handleSettle();
      return;
    }
    // Each step of a glide ends a scroll of its own. The glide says itself when it has arrived.
    if (isGliding) return;
    const { target } = motion;
    if (arriveAt(viewport, target) || !moving) return;
    const stoppedAt = viewport.scrollLeft;
    let frames = 0;
    const look = () => {
      stillFrame = null;
      if (motion.kind !== 'programmatic' || motion.target !== target) return;
      if (viewport.scrollLeft !== stoppedAt) return;
      frames += 1;
      if (frames < 10) {
        stillFrame = requestAnimationFrame(look);
        return;
      }
      observedActiveIndex = currentIndex;
      handleSettle(true);
    };
    if (stillFrame !== null) cancelAnimationFrame(stillFrame);
    stillFrame = requestAnimationFrame(look);
  }

  /** Ends the row's own move when it has come to its slide, and answers whether it has. */
  function arriveAt(viewport: HTMLElement, target: number): boolean {
    const row = readSlideRow(viewport, align);
    const nearest = nearestSlide(row, target);
    visualIndex = nearest;
    // From halfway on, what the move left behind no longer sets the row's height.
    if (nearest === target) settledIndex = target;
    if (!isAtSlide(row, target)) return false;
    arrived = true;
    setMotion({ kind: 'idle' });
    restAt(row, target);
    return true;
  }

  // Tier 2 (PLATFORM-POLICY.md): native `scrollend` owns settle detection when
  // the viewport supports it (wired below); this debounce is the required
  // fallback for environments without it (and stays the only path in tests,
  // since happy-dom has no `onscrollend`).
  function scheduleNativeScrollEnd(): void {
    if (viewportElement !== null && 'onscrollend' in viewportElement) return;
    scheduleFallbackSettle();
  }

  // Unconditional variant of the debounce above, for settle paths that don't
  // guarantee a resulting scroll (and therefore can't rely on `scrollend`
  // ever firing) — a cancelled gesture with no scroll delta is the case.
  function scheduleFallbackSettle(force = false): void {
    clearFallbackSettle();
    nativeScrollEndTimer = setTimeout(() => handleSettle(force), 100);
  }

  function onPointerDown(event: PointerEvent): void {
    // Only touch and pen pointers can pan the native scroller. A mouse press
    // on slide content (e.g. a link) must not widen the interaction-layout
    // window and jump the viewport to a neighbor's height for the duration of
    // an ordinary click. `useDragScroll` has already taken a mouse press that
    // stops a move of the row's own, so one still under way here was on a
    // control that is dragged itself, and is held like a touch.
    const isPan = event.pointerType === 'touch' || event.pointerType === 'pen';
    if (!isPan && motion.kind !== 'programmatic') return;

    // A pointer taking over always cancels any in-flight programmatic scroll.
    if (motion.kind === 'programmatic') {
      if (moving && viewportElement !== null) hold(viewportElement);
      setMotion({ kind: 'idle' });
    }
    activePointerIds.add(event.pointerId);
    endedUnderFinger = false;
    removePointerEndListeners();
    window.addEventListener('pointerup', finishPointerInteraction);
    window.addEventListener('pointercancel', finishPointerInteraction);
  }

  function onWheel(event: WheelEvent): void {
    const isHorizontallyDominant = Math.abs(event.deltaX) > Math.abs(event.deltaY);
    const isShiftScroll = event.shiftKey && Math.abs(event.deltaY) > 0;
    if (isHorizontallyDominant || isShiftScroll) {
      if (motion.kind !== 'user') observedActiveIndex = currentIndex;
      setMotion({ kind: 'user', source: 'wheel' });
      scheduleNativeScrollEnd();
    }
  }

  function onWindowBlur(): void {
    const hadPointers = activePointerIds.size > 0;
    const wasUserMotion = motion.kind === 'user';
    const wasProgrammaticMotion = motion.kind === 'programmatic';
    activePointerIds.clear();
    removePointerEndListeners();
    // Same reasoning as the pointercancel path: blur can interrupt a drag
    // before any scroll has actually happened, so `scrollend` isn't
    // guaranteed to ever fire.
    if (hadPointers && !wasUserMotion && !wasProgrammaticMotion) {
      observedActiveIndex = currentIndex;
      setMotion({ kind: 'user', source: 'touch' });
    }
    if (wasUserMotion || (hadPointers && !wasProgrammaticMotion))
      scheduleFallbackSettle(hadPointers);
    // Only relinquish programmatic/autoplay ownership if blur is actually
    // ending a tracked pointer interaction. An unrelated blur (e.g. focusing
    // browser chrome while a dot or autoplay transition is animating) must
    // not cancel that in-flight destination, or a subsequent intermediate
    // scroll event gets misread as native input and overwrites activeIndex.
    if (hadPointers && wasProgrammaticMotion) {
      setMotion({ kind: 'idle' });
    }
  }

  onDestroy(() => {
    removePointerEndListeners();
    stopHolding();
    if (stillFrame !== null) cancelAnimationFrame(stillFrame);
    clearFallbackSettle();
    if (scrollFrame !== null) cancelAnimationFrame(scrollFrame);
  });

  function onViewportScroll(): void {
    const viewport = viewportElement;
    if (clampedLength < 2 || viewport === null) return;
    // A mouse drag reads the row itself, in the frame that moves it.
    if (viewport.hasAttribute('data-cinder-dragging')) return;
    if (heldAt !== null) {
      if (holdFrame !== null || Math.abs(viewport.scrollLeft - heldAt) <= 1) return;
      endHold();
    }
    // The wait for a gesture that scrolls nothing ends here: the end of this scroll settles the row.
    clearFallbackSettle();
    endedUnderFinger = false;

    if (motion.kind === 'programmatic') {
      // Detect arrival at the destination — the layout window and motion
      // state can clear as soon as the geometry shows we're there, without
      // waiting for the settle debounce/scrollend.
      if (Math.abs(viewport.scrollLeft - setOffFrom) > 1) moving = true;
      if (scrollFrame !== null) return;
      scrollFrame = requestAnimationFrame(() => {
        scrollFrame = null;
        if (motion.kind === 'programmatic') arriveAt(viewport, motion.target);
      });
      return;
    }

    if (motion.kind !== 'user') {
      if (arrived) {
        // The last step of the move that has just ended is not a new one.
        if (isAtSlide(readSlideRow(viewport, align), currentIndex)) return;
        arrived = false;
      }
      setMotion({ kind: 'user', source: 'touch' });
      observedActiveIndex = currentIndex;
      // Until the next frame reads the row, the dot stays with the slide it starts at.
      visualIndex = currentIndex;
    }
    scheduleNativeScrollEnd();
    if (scrollFrame !== null) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = null;
      visualIndex = nearestSlide(readSlideRow(viewport, align), currentIndex);
    });
  }

  function transferFocusFromOutgoingSlide(): void {
    if (typeof document === 'undefined') return;
    const activeElement = document.activeElement;
    const outgoingSlide = viewportElement?.children[currentIndex];
    if (
      activeElement instanceof Node &&
      outgoingSlide instanceof HTMLElement &&
      outgoingSlide.contains(activeElement)
    ) {
      viewportElement?.focus();
    }
  }

  /**
   * The server HTML is one row a person can scroll with no script, so by the time this mounts they
   * may have moved it, or have focus in a slide that would turn inert. That slide becomes the
   * current one, as a finished scroll does.
   */
  function adoptPositionBeforeMount(): void {
    const viewport = viewportElement;
    if (viewport === null || clampedLength < 2) return;
    const focused = slideHolding(document.activeElement);
    let index = nearestSlide(readSlideRow(viewport, align), currentIndex);
    // A slide that stays usable keeps its focus without becoming current.
    if (focused >= 0 && slidesPerView !== 'auto' && !staysActive(focused, index)) {
      index = focused;
    }
    // A slide is focused only while it scrolls on its own, which ends here, so the row takes over.
    if ([...viewport.children].includes(document.activeElement as Element)) {
      viewport.focus({ preventScroll: true });
    }
    // Focus that arrived before the script paused nothing, and autoplay would rotate away from it.
    if (focused >= 0 && autoplay) userPaused = true;
    if (index === currentIndex) return;
    settledIndex = index;
    visualIndex = index;
    activeIndex = index;
    const slide = slides[index];
    if (slide) onActiveIndexChange?.(index, slide);
  }

  // Declared before the effect that scrolls to the current slide, so it cannot scroll the row back.
  onMount(() => {
    adoptPositionBeforeMount();
    mounted = true;
  });

  $effect(() => {
    if (viewportElement === null || clampedLength < 1) return;
    if (motion.kind === 'user' || activePointerIds.size > 0) return;
    const identityChanged = slideIdentity !== previousSlideIdentity;
    previousSlideIdentity = slideIdentity;
    if (identityChanged) {
      // The slide at `settledIndex` may no longer be the slide that was
      // physically visible before the reorder, so re-anchor from the DOM
      // instead of trusting the stale numeric index, and jump immediately
      // rather than animating from a now-meaningless "settled" position.
      settledIndex = nearestSlide(readSlideRow(viewportElement, align), currentIndex);
      scrollToActiveSlide('auto');
      return;
    }
    // The glide after a drag is already on its way there.
    if (
      motion.kind === 'programmatic' &&
      motion.source === 'drag' &&
      motion.target === currentIndex
    )
      return;
    scrollToActiveSlide();
  });

  // A new slide size or gap moves the places without changing the row's own width.
  $effect(() => {
    void resolvedSlideSize;
    void gap;
    untrack(() => {
      if (motion.kind === 'idle' && activePointerIds.size === 0) scrollToActiveSlide('auto');
    });
  });

  $effect(() => {
    const viewport = viewportElement;
    if (viewport === null || !('onscrollend' in viewport)) return;
    const handleScrollEnd = () => onScrollEnd(viewport);
    viewport.addEventListener('scrollend', handleScrollEnd);
    return () => viewport.removeEventListener('scrollend', handleScrollEnd);
  });

  $effect(() => {
    const viewport = viewportElement;
    if (viewport === null) return;
    let rightToLeft = isRightToLeftElement(viewport);
    return observeTextDirection(viewport, () => {
      // Told of every attribute that changes on the row, those a drag sets on it included.
      const before = rightToLeft;
      rightToLeft = isRightToLeftElement(viewport);
      if (rightToLeft === before) return;
      if (motion.kind === 'user' || activePointerIds.size > 0) return;
      scrollToActiveSlide('auto');
    });
  });
</script>

<svelte:window onblur={onWindowBlur} />

<section
  {...rest}
  class={classNames('cinder-carousel', className)}
  aria-roledescription="carousel"
  aria-label={label}
  aria-describedby={description ? descriptionId : undefined}
  data-cinder-align={align === 'center' ? 'center' : undefined}
  style:--cinder-carousel-slide-size={resolvedSlideSize}
  style:--cinder-carousel-gap={isMultiView ? gap : undefined}
  onkeydown={onKeydown}
  onmouseenter={onMouseEnter}
  onmouseleave={onMouseLeave}
  onfocusin={onFocusIn}
  onfocusout={onFocusOut}
  tabindex="-1"
>
  {#if description}
    <p id={descriptionId} class="cinder-carousel__sr-only">{description}</p>
  {/if}
  <p
    class="cinder-carousel__sr-only"
    aria-live={shouldAutoplay || (motion.kind === 'programmatic' && motion.source === 'autoplay')
      ? 'off'
      : 'polite'}
    aria-atomic="true"
  >
    {liveAnnouncement}
  </p>

  {#if autoplay && !reducedMotion.current}
    <button
      type="button"
      class="cinder-carousel__control cinder-carousel__control--pause"
      aria-label={userPaused
        ? (controlLabels?.play ?? 'Play carousel rotation')
        : (controlLabels?.pause ?? 'Pause carousel rotation')}
      onpointerdown={onRotationControlPointerDown}
      onpointercancel={onRotationControlPointerCancel}
      onclick={onRotationControlClick}
    >
      {userPaused ? (controlLabels?.play ?? 'Play') : (controlLabels?.pause ?? 'Pause')}
    </button>
  {/if}

  <!-- The slides with Previous at their inline start and Next at their inline end, in gutters
       beside the viewport so they never cover a slide. The buttons follow the viewport in the
       document, so the tab order is slides, Previous, Next, then the page buttons. -->
  <div class="cinder-carousel__stage">
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (native scroll viewport must be keyboard reachable for carousel slide shortcuts) -->
    <div
      class="cinder-carousel__viewport"
      role="group"
      aria-label={`${label} slides`}
      tabindex="0"
      {...{ [UNHYDRATED_ATTRIBUTE]: mounted ? undefined : '' }}
      data-cinder-gliding={isGliding ? '' : undefined}
      bind:this={viewportElement}
      style:gap={isMultiView ? 'var(--cinder-carousel-gap, var(--cinder-space-3))' : undefined}
      {@attach observeViewport}
      {@attach dragScroll}
      onscroll={onViewportScroll}
      onpointerdown={onPointerDown}
      onwheel={onWheel}
    >
      {#if slides.length > 0}
        {#each slides as slide, index (slide.id)}
          <article
            class="cinder-carousel__slide"
            role="group"
            aria-roledescription="slide"
            aria-label={`${index + 1} of ${slides.length}: ${slide.label}`}
            aria-hidden={isSlideHidden(index) ? 'true' : undefined}
            inert={isSlideHidden(index)}
            data-cinder-collapsed={collapses && !isInteractionLayoutSlide(index) ? '' : undefined}
            data-cinder-outside-view={!mounted &&
            slidesPerView !== 'auto' &&
            initialSlideOrder(index) >= visibleRangeSize
              ? ''
              : undefined}
            data-cinder-served-place={servedPlace(index)}
            style:order={initialSlideOrder(index)}
          >
            {#if slideSnippet}
              {@render slideSnippet(slide, { index, active: isSlideActive(index) })}
            {:else if slide.href}
              <a class="cinder-carousel__link" href={slide.href}>
                {#if slide.imageSrc}
                  <img
                    class="cinder-carousel__image"
                    src={slide.imageSrc}
                    alt={slide.imageAlt ?? slide.title ?? slide.label}
                    loading={isSlideActive(index) ? 'eager' : 'lazy'}
                  />
                {/if}
                {#if slide.title}
                  <h3 class="cinder-carousel__title">{slide.title}</h3>
                {/if}
                {#if slide.description}
                  <p class="cinder-carousel__description">{slide.description}</p>
                {/if}
                {#if !slide.imageSrc && !slide.title && !slide.description}
                  <p class="cinder-carousel__description">{slide.label}</p>
                {/if}
              </a>
            {:else}
              {#if slide.imageSrc}
                <img
                  class="cinder-carousel__image"
                  src={slide.imageSrc}
                  alt={slide.imageAlt ?? slide.title ?? slide.label}
                  loading={isSlideActive(index) ? 'eager' : 'lazy'}
                />
              {/if}
              {#if slide.title}
                <h3 class="cinder-carousel__title">{slide.title}</h3>
              {/if}
              {#if slide.description}
                <p class="cinder-carousel__description">{slide.description}</p>
              {/if}
              {#if !slide.imageSrc && !slide.title && !slide.description}
                <p class="cinder-carousel__description">{slide.label}</p>
              {/if}
            {/if}
          </article>
        {/each}
      {/if}
    </div>

    <div class="cinder-carousel__nav" role="group" aria-label={`${label} navigation`}>
      <Tooltip text={previousLabel} describe={false}>
        <button
          type="button"
          class="cinder-carousel__control cinder-carousel__control--previous"
          aria-label={previousLabel}
          onclick={() => goPrevious('control')}
          disabled={slides.length < 2 || isAtStart}
        >
          <ChevronLeft size={18} aria-hidden="true" />
        </button>
      </Tooltip>
      <Tooltip text={nextLabel} describe={false}>
        <button
          type="button"
          class="cinder-carousel__control cinder-carousel__control--next"
          aria-label={nextLabel}
          onclick={() => goNext('control')}
          disabled={slides.length < 2 || isAtEnd}
        >
          <ChevronRight size={18} aria-hidden="true" />
        </button>
      </Tooltip>
    </div>
  </div>

  {#if resolvedIndicators !== 'none'}
    <div class="cinder-carousel__controls" role="group" aria-label={`${label} controls`}>
      {#if resolvedIndicators === 'dots'}
        <div
          class="cinder-carousel__dots"
          role="group"
          aria-label={controlLabels?.picker ?? 'Choose slide'}
        >
          {#each slides as slide, index (slide.id)}
            <button
              type="button"
              class="cinder-carousel__dot"
              aria-label={`Go to ${slide.label}`}
              aria-current={index === displayIndex ? 'true' : undefined}
              onclick={() => goTo(index, undefined, 'control')}
            ></button>
          {/each}
        </div>
      {:else}
        <div class="cinder-carousel__counter" aria-hidden="true">
          {displayIndex + 1} / {clampedLength}
        </div>
      {/if}
    </div>
  {/if}
</section>
