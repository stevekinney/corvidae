<script lang="ts" module>
  export type { StackedSectionsContext, StackedSectionsProps } from './stacked-sections.types.ts';
</script>

<script lang="ts" generics="TItem">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { useReducedMotion } from '@lostgradient/foundation/utilities/use-reduced-motion.svelte.ts';
  import { coverProgress, readLength, sectionScale } from './stacked-sections-scale.ts';
  import type { StackedSectionsProps } from './stacked-sections.types.ts';
  import './stacked-sections.css';

  let {
    items,
    section,
    getKey,
    scaleCovered = true,
    offset,
    inset,
    top,
    gap,
    runway,
    label,
    class: customClassName,
    ...rest
  }: StackedSectionsProps<TItem> = $props();

  const reducedMotion = useReducedMotion();
  const count = $derived(items.length);
  const mergedClassName = $derived(classNames('cinder-stacked-sections', customClassName));
  const normalizedLabel = $derived(
    typeof label === 'string' && label.trim().length > 0 ? label.trim() : undefined,
  );
  const ariaLabelledby = $derived(rest['aria-labelledby']);
  const role = $derived(
    normalizedLabel || (typeof ariaLabelledby === 'string' && ariaLabelledby.trim().length > 0)
      ? 'region'
      : undefined,
  );
  const scaling = $derived(scaleCovered && !reducedMotion.current);

  let root: HTMLDivElement | undefined = $state();

  function keyFor(item: TItem, index: number): string | number {
    return getKey ? getKey(item, index) : index;
  }

  const measuredRunway = $derived(runway === 'auto');
  const sectionKeys = $derived(items.map((item, index) => keyFor(item, index)));

  function readCards(element: HTMLElement): HTMLElement[] {
    return Array.from(
      element.querySelectorAll<HTMLElement>(':scope > .cinder-stacked-sections__card'),
    );
  }

  function readContent(card: HTMLElement): HTMLElement | null {
    return card.querySelector<HTMLElement>(':scope > .cinder-stacked-sections__content');
  }

  function resetCard(card: HTMLElement): void {
    readContent(card)?.style.removeProperty('--_cinder-stacked-sections-scale');
    card.removeAttribute('data-cinder-covered');
  }

  /** Pixels; a computed value that is not a length (as in a test DOM) reads as `0`. */
  function readPixels(value: string): number {
    return Number.parseFloat(value) || 0;
  }

  /** The height sticky sections pin within: the nearest scroll container's, less its padding, or the viewport's. */
  function readPinningHeight(element: HTMLElement): number {
    for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor);
      if (/^(auto|scroll|overlay)$/u.test(style.overflowY)) {
        return (
          ancestor.clientHeight - readPixels(style.paddingTop) - readPixels(style.paddingBottom)
        );
      }
    }
    return element.ownerDocument.documentElement.clientHeight;
  }

  /**
   * Leaves just enough room after the last section for it to reach its pin
   * line, so the stack finishes stacking however short its sections are, and
   * the scroll ends with the whole stack in view rather than scrolling it away.
   */
  function measureTail(element: HTMLElement, cards: HTMLElement[], gapPixels: number): void {
    const last = cards.at(-1);
    if (!last) return;
    const needed =
      readPinningHeight(element) -
      readPixels(getComputedStyle(last).top) -
      last.offsetHeight -
      gapPixels;
    element.style.setProperty('--_cinder-stacked-sections-tail', `${Math.max(0, needed)}px`);
  }

  function measure(element: HTMLElement, withScale: boolean, withTail: boolean): void {
    const cards = readCards(element);
    const style = getComputedStyle(element);
    const gapPixels = readPixels(style.rowGap);
    if (withTail) measureTail(element, cards, gapPixels);
    else element.style.removeProperty('--_cinder-stacked-sections-tail');
    const rootFontSize =
      readPixels(getComputedStyle(element.ownerDocument.documentElement).fontSize) || 16;
    const insetPixels = readLength(
      style.getPropertyValue('--cinder-stacked-sections-inset'),
      rootFontSize,
      rootFontSize,
    );
    for (const [index, card] of cards.entries()) {
      const next = cards[index + 1];
      if (!next) {
        resetCard(card);
        continue;
      }
      const cardBox = card.getBoundingClientRect();
      // Rectangles are in on-screen units; scale layout lengths to match so a
      // transformed ancestor leaves the ratio unchanged.
      const onScreenScale = card.offsetHeight > 0 ? cardBox.height / card.offsetHeight : 1;
      // Each section pins one offset lower than the last, so the next section
      // is pinned once it sits that step below this one.
      const pinnedStep =
        (readPixels(getComputedStyle(next).top) - readPixels(getComputedStyle(card).top)) *
        onScreenScale;
      const separation = next.getBoundingClientRect().top - cardBox.top - pinnedStep;
      const distance = cardBox.height + gapPixels * onScreenScale - pinnedStep;
      const progress = coverProgress(separation, distance);
      card.toggleAttribute('data-cinder-covered', progress >= 1);
      const content = readContent(card);
      if (!content) continue;
      if (!withScale) {
        content.style.removeProperty('--_cinder-stacked-sections-scale');
        continue;
      }
      const scale = sectionScale({
        index,
        count: cards.length,
        inset: insetPixels,
        width: content.offsetWidth,
        progress,
      });
      content.style.setProperty('--_cinder-stacked-sections-scale', String(scale));
    }
  }

  $effect(() => {
    const element = root;
    // Read the keys so the effect re-runs, and observes the new sections, when
    // an item is replaced without changing how many there are.
    void sectionKeys;
    if (!element || count < 2) return;
    // Read here so the effect re-runs when scaling turns on or off.
    const withScale = scaling;
    const withTail = measuredRunway;
    const measureNow = () => measure(element, withScale, withTail);

    let pendingFrame: number | null = null;
    const schedule = () => {
      if (pendingFrame !== null) return;
      pendingFrame = requestAnimationFrame(() => {
        pendingFrame = null;
        measureNow();
      });
    };

    measureNow();
    // Capture scroll events from any scroll container, so the stack works on
    // window scroll and inside a nested scroller alike.
    element.ownerDocument.addEventListener('scroll', schedule, { capture: true, passive: true });
    // A width change (a sidebar collapsing, a font loading) changes the scale,
    // and a section's height or the viewport's changes the room after the stack.
    const view = element.ownerDocument.defaultView ?? window;
    view.addEventListener('resize', schedule, { passive: true });
    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(schedule);
    resizeObserver?.observe(element);
    for (const card of readCards(element)) resizeObserver?.observe(card);

    return () => {
      element.ownerDocument.removeEventListener('scroll', schedule, { capture: true });
      view.removeEventListener('resize', schedule);
      resizeObserver?.disconnect();
      if (pendingFrame !== null) cancelAnimationFrame(pendingFrame);
      element.style.removeProperty('--_cinder-stacked-sections-tail');
      for (const card of readCards(element)) resetCard(card);
    };
  });
</script>

<div
  {...rest}
  bind:this={root}
  class={mergedClassName}
  aria-label={normalizedLabel}
  {role}
  data-cinder-scaling={scaling ? '' : undefined}
  style:--cinder-stacked-sections-offset={offset}
  style:--cinder-stacked-sections-inset={inset}
  style:--_cinder-stacked-sections-top={top}
  style:--cinder-stacked-sections-gap={gap}
  style:--cinder-stacked-sections-runway={measuredRunway ? undefined : runway}
>
  {#each items as item, index (keyFor(item, index))}
    <div class="cinder-stacked-sections__card" style:--_cinder-stacked-sections-index={index}>
      <div class="cinder-stacked-sections__content">
        {@render section(item, { index, count })}
      </div>
    </div>
  {/each}
  <div class="cinder-stacked-sections__tail" aria-hidden="true"></div>
</div>
