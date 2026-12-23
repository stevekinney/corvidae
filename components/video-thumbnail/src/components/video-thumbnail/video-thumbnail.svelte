<script lang="ts" module>
  export type { VideoThumbnailProps } from './video-thumbnail.types.ts';
</script>

<script lang="ts">
  import { untrack } from 'svelte';

  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { useReducedMotion } from '@lostgradient/foundation/utilities/use-reduced-motion.svelte.ts';
  import { isPlayableMediaSource } from '@lostgradient/media-player/components/_internal/media-player-state.svelte.ts';
  import { Play, VideoOff } from '@lostgradient/foundation/components/icons/index.ts';
  import { seekToPosterFrame } from '@lostgradient/foundation/components/_internal/poster-frame.ts';
  import type { VideoThumbnailProps } from './video-thumbnail.types.ts';
  import './video-thumbnail.css';

  let {
    src,
    label,
    poster,
    posterTime,
    previewOnHover = false,
    ratio = '16 / 9',
    fit,
    fallback,
    playGlyph = true,
    duration,
    class: customClassName,
    ...rest
  }: VideoThumbnailProps = $props();

  const motion = useReducedMotion();

  let root = $state<HTMLDivElement | null>(null);
  let video = $state<HTMLVideoElement | null>(null);
  let erroredSource = $state<string | undefined>(undefined);
  // The glyph says "this plays"; once a preview is playing it steps aside so the picture shows.
  let previewPlaying = $state(false);

  const playable = $derived(isPlayableMediaSource(src));
  const unavailable = $derived(!playable || erroredSource === src);

  // A poster image wins over a poster frame: with both set the element is never moved to
  // `posterTime` on load.
  function showPosterFrame(): void {
    if (video === null || poster || posterTime === undefined || !video.paused) return;
    seekToPosterFrame(video, posterTime);
  }

  // An element whose metadata arrived before this handler was attached (a hydrated page) or whose
  // `posterTime` changed afterwards still moves to the new frame.
  $effect(() => {
    void posterTime;
    void poster;
    untrack(() => {
      if (video !== null && video.readyState >= 1) showPosterFrame();
    });
  });

  function stopPreview(element: HTMLVideoElement): void {
    element.pause();
    if (!seekToPosterFrame(element, posterTime ?? 0) && element.currentTime !== 0) {
      element.currentTime = 0;
    }
  }

  $effect(() => {
    const element = video;
    if (motion.current && element !== null && !element.paused) {
      untrack(() => stopPreview(element));
    }
  });

  // The thumbnail sits under a stretched link inside a grid item, which takes the pointer over
  // it, so the item is the host. Outside one, the closest link or button is, so a linked card's
  // hover and keyboard focus reach the preview; with neither, the thumbnail is its own host.
  $effect(() => {
    if (!previewOnHover || root === null || video === null) return;
    const host =
      root.closest<HTMLElement>('.cinder-grid-list__item') ??
      root.closest<HTMLElement>('a[href], button') ??
      root;
    const element = video;
    // The preview runs while the pointer or focus is in the host, and stops only when neither is.
    let pointerInside = false;
    let focusInside = false;
    let touchFocus = false;
    const owner = host.ownerDocument;

    const resetTouchFocus = (): void => {
      touchFocus = false;
    };
    const onPointerDown = (event: PointerEvent): void => {
      touchFocus = event.pointerType === 'touch';
      owner.removeEventListener('keydown', resetTouchFocus, true);
      if (touchFocus) {
        // Tab can move focus into this host from a control outside it.
        owner.addEventListener('keydown', resetTouchFocus, { capture: true, once: true });
      }
    };

    // A touch has no hover: its pointerenter belongs to a tap that is about to navigate, and
    // starting here would begin a download the person never asked for.
    const fromHoverDevice = (event: Event): boolean =>
      !(event instanceof PointerEvent) ||
      event.pointerType === 'mouse' ||
      event.pointerType === 'pen';

    const play = (): void => {
      if (motion.current || unavailable) return;
      // play() rejects when the browser blocks or aborts playback; the element's own pause and
      // error events carry the resulting state.
      void element.play()?.catch(() => {});
    };
    const stopWhenIdle = (): void => {
      if (!pointerInside && !focusInside) stopPreview(element);
    };
    const onPointerEnter = (event: Event): void => {
      if (!fromHoverDevice(event)) return;
      pointerInside = true;
      play();
    };
    const onPointerLeave = (event: Event): void => {
      if (!fromHoverDevice(event)) return;
      pointerInside = false;
      stopWhenIdle();
    };
    const onFocusIn = (): void => {
      if (touchFocus) return;
      focusInside = true;
      play();
    };
    // Focus moving between controls inside the host keeps the preview running.
    const onFocusOut = (event: FocusEvent): void => {
      if (
        !focusInside ||
        (event.relatedTarget instanceof Node && host.contains(event.relatedTarget))
      )
        return;
      focusInside = false;
      stopWhenIdle();
    };

    host.addEventListener('pointerdown', onPointerDown, true);
    host.addEventListener('pointerenter', onPointerEnter);
    host.addEventListener('focusin', onFocusIn);
    host.addEventListener('pointerleave', onPointerLeave);
    host.addEventListener('focusout', onFocusOut);
    return () => {
      owner.removeEventListener('keydown', resetTouchFocus, true);
      host.removeEventListener('pointerdown', onPointerDown, true);
      host.removeEventListener('pointerenter', onPointerEnter);
      host.removeEventListener('focusin', onFocusIn);
      host.removeEventListener('pointerleave', onPointerLeave);
      host.removeEventListener('focusout', onFocusOut);
      if (!element.paused) stopPreview(element);
    };
  });
</script>

<!-- The wrapper is the image: it carries the name, so the video and the fallback inside it stay
  out of the accessibility tree. `label=""` marks the whole thumbnail decorative. -->
<div
  {...rest}
  bind:this={root}
  class={classNames('cinder-video-thumbnail', customClassName)}
  data-cinder-fit={fit}
  data-cinder-unavailable={unavailable ? '' : undefined}
  role={label === '' ? undefined : 'img'}
  aria-label={label === '' ? undefined : label}
  aria-hidden={label === '' ? 'true' : undefined}
  style:aspect-ratio={ratio}
>
  {#if unavailable}
    {#if fallback}
      {@render fallback()}
    {:else}
      <span class="cinder-video-thumbnail__fallback" aria-hidden="true">
        <VideoOff />
      </span>
    {/if}
  {:else}
    <video
      bind:this={video}
      class="cinder-video-thumbnail__media"
      src={playable ? src : undefined}
      {poster}
      muted
      playsinline
      preload="metadata"
      aria-hidden="true"
      onloadedmetadata={showPosterFrame}
      onplay={() => {
        previewPlaying = true;
      }}
      onpause={() => {
        previewPlaying = false;
      }}
      onerror={() => {
        erroredSource = src;
      }}
    ></video>
    <!-- Without a mark, a thumbnail is a still picture. Both marks are decoration over the frame
         (the wrapper carries the name), on the inverse chip so they read on any frame. -->
    {#if playGlyph}
      <span
        class="cinder-video-thumbnail__play"
        aria-hidden="true"
        data-cinder-playing={previewPlaying ? '' : undefined}
      >
        <Play />
      </span>
    {/if}
    {#if duration}
      <span class="cinder-video-thumbnail__duration" aria-hidden="true">{duration}</span>
    {/if}
  {/if}
</div>
