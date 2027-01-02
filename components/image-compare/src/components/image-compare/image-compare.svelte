<script lang="ts" module>
  export type {
    ImageCompareImage,
    ImageCompareMode,
    ImageCompareOffset,
    ImageCompareProps,
  } from './image-compare.types.ts';

  /** Clamps a wipe position to 0 to 1; a non-finite one falls back to the middle. */
  function clampPosition(value: number): number {
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.5;
  }

  /** What the wipe shows, in words: the share of each image, named by its label. */
  function describeWipe(percent: number, before: string, after: string): string {
    if (percent <= 0) return `All ${after}`;
    if (percent >= 100) return `All ${before}`;
    if (percent === 50) return `Half ${before}, half ${after}`;
    return `${percent}% ${before}, ${100 - percent}% ${after}`;
  }
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  // The component, not its barrel: the barrel evaluates slider.css, which would move Slider's rules
  // ahead of their recorded place in the root's CSS order. image-compare.css imports them instead.
  import Slider from '@lostgradient/slider/components/slider/slider.svelte';

  import type { ImageCompareProps } from './image-compare.types.ts';
  import './image-compare.css';

  let {
    before,
    after,
    mode = 'side-by-side',
    position = $bindable(0.5),
    offset = $bindable(),
    class: customClassName,
    ...rest
  }: ImageCompareProps = $props();

  const generatedId = $props.id();
  const beforeCaptionId = `${generatedId}-before-caption`;
  const afterCaptionId = `${generatedId}-after-caption`;

  const clamped = $derived(clampPosition(position));
  // One decimal place of a percent, rounded once, so the two sides add up to exactly 100.
  const beforeShare = $derived(Math.round(clamped * 1000) / 10);
  const afterShare = $derived(Math.round((100 - beforeShare) * 10) / 10);
  const sliderValue = $derived(Math.round(clamped * 100));
  // No offset, or a zero one, leaves `before` where it is.
  const beforeTransform = $derived(
    !offset || (offset.x === 0 && offset.y === 0)
      ? undefined
      : `translate(${offset.x}px, ${offset.y}px)`,
  );

  // A source that fails to load is swapped for a labelled surface, so a pane or the wipe frame
  // keeps a box instead of collapsing to nothing or to the browser's broken-image glyph.
  let failedSources = $state<string[]>([]);
  function markFailed(source: string) {
    if (!failedSources.includes(source)) failedSources = [...failedSources, source];
  }

  // Side by side: a scroll in one pane moves the other to the same pixel offset. The pane being
  // moved fires its own scroll event; `echo` remembers where it was put, so that event is not
  // taken for the reader's and sent back.
  let beforePane = $state<HTMLDivElement>();
  let afterPane = $state<HTMLDivElement>();
  const echo = new WeakMap<HTMLElement, { top: number; left: number }>();

  function syncScroll(source: HTMLDivElement | undefined, target: HTMLDivElement | undefined) {
    if (!source || !target) return;
    const expected = echo.get(source);
    if (expected && expected.top === source.scrollTop && expected.left === source.scrollLeft) {
      echo.delete(source);
      return;
    }
    echo.delete(source);
    if (target.scrollTop === source.scrollTop && target.scrollLeft === source.scrollLeft) return;
    target.scrollTop = source.scrollTop;
    target.scrollLeft = source.scrollLeft;
    echo.set(target, { top: target.scrollTop, left: target.scrollLeft });
  }

  // Wipe: the handle is pointer-only (the Slider is the keyboard control), and a drag sets the
  // position from the pointer's place across the frame, so it never drifts from the cursor.
  let frame = $state<HTMLDivElement>();
  let dragging = $state(false);

  function positionAt(clientX: number) {
    const rect = frame?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    position = clampPosition((clientX - rect.left) / rect.width);
  }

  function handlePointerDown(event: PointerEvent) {
    if (event.button !== 0) return;
    event.preventDefault();
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    dragging = true;
  }

  function handlePointerMove(event: PointerEvent) {
    if (dragging) positionAt(event.clientX);
  }

  function handlePointerEnd(event: PointerEvent) {
    if (!dragging) return;
    dragging = false;
    (event.currentTarget as HTMLElement).releasePointerCapture?.(event.pointerId);
  }
</script>

{#snippet missing(alternative: string)}
  <span class="cinder-image-compare__missing" role="img" aria-label={alternative}>
    <span aria-hidden="true">{alternative}</span>
  </span>
{/snippet}

<div class={classNames('cinder-image-compare', customClassName)} data-cinder-mode={mode} {...rest}>
  {#if mode === 'wipe' || mode === 'difference'}
    <!-- A frame wider than the viewport scrolls, so the viewport takes focus for keyboard scrolling. -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div
      class="cinder-image-compare__viewport"
      role="region"
      aria-label={mode === 'difference'
        ? `Difference between ${before.label} and ${after.label}`
        : `${before.label} and ${after.label}`}
      tabindex="0"
    >
      <!-- Screenshots are physical pixels, so the wipe runs left to right in every direction. -->
      <div class="cinder-image-compare__frame" dir="ltr" bind:this={frame}>
        {#if failedSources.includes(after.src)}
          {@render missing(after.alt)}
        {:else}
          <img
            class="cinder-image-compare__image cinder-image-compare__image--after"
            src={after.src}
            alt={after.alt}
            draggable="false"
            onerror={() => markFailed(after.src)}
          />
        {/if}
        <div
          class="cinder-image-compare__layer"
          data-cinder-image-compare-layer="before"
          style:clip-path={mode === 'wipe' ? `inset(0 ${afterShare}% 0 0)` : undefined}
        >
          {#if failedSources.includes(before.src)}
            {@render missing(before.alt)}
          {:else}
            <img
              class="cinder-image-compare__image cinder-image-compare__image--before"
              src={before.src}
              alt={before.alt}
              draggable="false"
              style:transform={beforeTransform}
              onerror={() => markFailed(before.src)}
            />
          {/if}
        </div>
        {#if mode === 'wipe'}
          <div
            class="cinder-image-compare__divider"
            style:inset-inline-start={`${beforeShare}%`}
            aria-hidden="true"
          ></div>
          <span
            class="cinder-image-compare__handle"
            data-cinder-dragging={dragging ? '' : undefined}
            style:--_cinder-image-compare-position={`${beforeShare}%`}
            aria-hidden="true"
            onpointerdown={handlePointerDown}
            onpointermove={handlePointerMove}
            onpointerup={handlePointerEnd}
            onpointercancel={handlePointerEnd}
            onlostpointercapture={() => (dragging = false)}
          ></span>
          <!-- The labels stick to the viewport's edges, so both stay visible while a wide frame scrolls. -->
          <div class="cinder-image-compare__edge-labels">
            <!-- A side wiped out completely has no image left to name, so its chip is not drawn. -->
            <span
              class="cinder-image-compare__edge-label cinder-image-compare__edge-label--before"
              data-cinder-wiped-out={beforeShare <= 0 ? '' : undefined}
              aria-hidden="true">{before.label}</span
            >
            <span
              class="cinder-image-compare__edge-label cinder-image-compare__edge-label--after"
              data-cinder-wiped-out={afterShare <= 0 ? '' : undefined}
              aria-hidden="true">{after.label}</span
            >
          </div>
        {/if}
      </div>
    </div>
    {#if mode === 'wipe'}
      <div class="cinder-image-compare__control">
        <span class="cinder-image-compare__end">{before.label}</span>
        <Slider
          class="cinder-image-compare__slider"
          label="Wipe position"
          headerVisible={false}
          min={0}
          max={100}
          step={1}
          bind:value={() => sliderValue, (next) => (position = clampPosition(next / 100))}
          valueText={(value) => describeWipe(value, before.label, after.label)}
        />
        <span class="cinder-image-compare__end">{after.label}</span>
      </div>
    {/if}
  {:else}
    <div class="cinder-image-compare__pair">
      <figure class="cinder-image-compare__figure">
        <figcaption id={beforeCaptionId} class="cinder-image-compare__caption">
          {before.label}{#if before.caption}{' '}<span class="cinder-image-compare__caption-detail"
              >{before.caption}</span
            >{/if}
        </figcaption>
        <!-- The pane scrolls, so it takes focus for keyboard scrolling; its caption names it. -->
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <div
          class="cinder-image-compare__pane"
          role="region"
          aria-labelledby={beforeCaptionId}
          tabindex="0"
          bind:this={beforePane}
          onscroll={() => syncScroll(beforePane, afterPane)}
        >
          {#if failedSources.includes(before.src)}
            {@render missing(before.alt)}
          {:else}
            <img
              class="cinder-image-compare__image"
              src={before.src}
              alt={before.alt}
              onerror={() => markFailed(before.src)}
            />
          {/if}
        </div>
      </figure>
      <figure class="cinder-image-compare__figure">
        <figcaption id={afterCaptionId} class="cinder-image-compare__caption">
          {after.label}{#if after.caption}{' '}<span class="cinder-image-compare__caption-detail"
              >{after.caption}</span
            >{/if}
        </figcaption>
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <div
          class="cinder-image-compare__pane"
          role="region"
          aria-labelledby={afterCaptionId}
          tabindex="0"
          bind:this={afterPane}
          onscroll={() => syncScroll(afterPane, beforePane)}
        >
          {#if failedSources.includes(after.src)}
            {@render missing(after.alt)}
          {:else}
            <img
              class="cinder-image-compare__image"
              src={after.src}
              alt={after.alt}
              onerror={() => markFailed(after.src)}
            />
          {/if}
        </div>
      </figure>
    </div>
  {/if}
</div>
