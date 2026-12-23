<script lang="ts" module>
  import type { Attachment } from 'svelte/attachments';
  import type { ScrollAreaElement } from './scroll-area.types.ts';

  import { overflowFadeEdges } from '@lostgradient/foundation/utilities/attachments.ts';

  const explicitRegionElements = new Set<ScrollAreaElement>(['div', 'pre']);
  const noopScrollFadeAttachment: Attachment<HTMLElement> = () => {};

  type ScrollFadeKey = 'block' | 'inline' | 'both';

  /**
   * Marks the scroller with `data-cinder-scroll-fade` and keeps each fading axis's
   * overflow attributes current, so `scroll-area.css` can mask the edges that have more content
   * past them. A mask paints no colour, so the fade follows whatever background is behind it.
   */
  function scrollFade(key: ScrollFadeKey): Attachment<HTMLElement> {
    const measures = (key === 'both' ? (['block', 'inline'] as const) : [key]).map((axis) =>
      overflowFadeEdges(axis),
    );
    return (node) => {
      node.setAttribute('data-cinder-scroll-fade', key);
      const stops = measures.map((measure) => measure(node));
      return () => {
        for (const stop of stops) stop?.();
        node.removeAttribute('data-cinder-scroll-fade');
      };
    };
  }

  export type {
    ScrollAreaDirection,
    ScrollAreaElement,
    ScrollAreaProps,
  } from './scroll-area.types.ts';
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import type { ScrollAreaProps } from './scroll-area.types.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import { useDragScroll } from '@lostgradient/foundation/utilities/use-drag-scroll.svelte.ts';
  import { useFinePointer } from '@lostgradient/foundation/utilities/use-fine-pointer.svelte.ts';
  import { useReducedMotion } from '@lostgradient/foundation/utilities/use-reduced-motion.svelte.ts';
  import './scroll-area.css';

  let {
    direction = 'vertical',
    maxHeight,
    maxWidth,
    label,
    tabindex = 0,
    as = 'div',
    dragToScroll = false,
    class: className,
    scrollFadeVisible = true,
    children,
    ...rest
  }: ScrollAreaProps = $props();

  // Every scrolling axis fades at an edge with more content past it; `direction="both"` fades on
  // both axes, so a wide table clipped at the inline end shows it continues.
  const scrollFadeKey = $derived<ScrollFadeKey | undefined>(
    !scrollFadeVisible
      ? undefined
      : direction === 'both'
        ? 'both'
        : direction === 'horizontal'
          ? 'inline'
          : 'block',
  );
  // Memoized on `scrollFadeKey` so the attachment's identity stays stable
  // across unrelated re-renders — Svelte tears down and re-runs an
  // attachment whenever its reference changes.
  const scrollFadeAttachment = $derived(
    scrollFadeKey ? scrollFade(scrollFadeKey) : noopScrollFadeAttachment,
  );

  const finePointer = useFinePointer();
  const reducedMotion = useReducedMotion();

  $effect(() => {
    if (dragToScroll && direction === 'both') {
      devWarn(
        '[cinder/ScrollArea] `dragToScroll` is not supported with `direction="both"` yet; it is being ignored.',
      );
    }
  });

  // `axis` is captured once, like `useResizeObserver`'s `box` option — if a
  // consumer changes `direction` after mount, a fresh instance (a keyed
  // `{#key direction}` around the component) picks up the new axis, matching
  // that existing attachment's documented behavior for the same reason.
  // Momentum and rubber-band are exactly the inertial motion
  // `prefers-reduced-motion` is about — see Carousel's identical gating.
  const dragScroll = useDragScroll({
    axis: untrack(() => (direction === 'horizontal' ? 'x' : 'y')),
    enabled: () =>
      dragToScroll && direction !== 'both' && finePointer.current && !reducedMotion.current,
  });

  const normalizedAriaLabel = $derived(
    typeof label === 'string' && label.trim().length > 0 ? label.trim() : undefined,
  );
  // `aria-labelledby` reaches the element through `...rest`. Treat it the same as
  // the `label` prop for landmark purposes: a neutral element (`div`/`pre`) with an
  // accessible name — whether from `label` or `aria-labelledby` — becomes a
  // region landmark. Without this, `<ScrollArea as="div" aria-labelledby="…">`
  // would be a named, focusable, but landmark-less container while the `label`
  // form would not — an asymmetry invisible to the consumer.
  const ariaLabelledby = $derived((rest as { 'aria-labelledby'?: string })['aria-labelledby']);
  const hasAccessibleName = $derived(
    Boolean(normalizedAriaLabel) ||
      (typeof ariaLabelledby === 'string' && ariaLabelledby.trim().length > 0),
  );
  const role = $derived(hasAccessibleName && explicitRegionElements.has(as) ? 'region' : undefined);
</script>

<svelte:element
  this={as}
  {...rest}
  class={classNames('cinder-scroll-area', className)}
  data-cinder-direction={direction}
  data-cinder-drag-to-scroll={dragToScroll && direction !== 'both' ? '' : undefined}
  {role}
  aria-label={normalizedAriaLabel}
  {tabindex}
  style:max-block-size={maxHeight}
  style:max-inline-size={maxWidth}
  {@attach scrollFadeAttachment}
  {@attach dragScroll}
>
  {@render children()}
</svelte:element>
