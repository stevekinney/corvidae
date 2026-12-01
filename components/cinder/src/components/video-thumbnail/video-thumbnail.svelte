<script lang="ts" module>
  export type { VideoThumbnailProps } from './video-thumbnail.types.ts';
</script>

<script lang="ts">
  import { untrack } from 'svelte';

  import { classNames } from '../../utilities/class-names.ts';
  import { useReducedMotion } from '../../utilities/use-reduced-motion.svelte.ts';
  import { isPlayableMediaSource } from '../_internal/media-player-state.svelte.ts';
  import { seekToPosterFrame } from '../_internal/poster-frame.ts';
  import type { VideoThumbnailProps } from './video-thumbnail.types.ts';

  let {
    src,
    label,
    poster,
    posterTime,
    previewOnHover = false,
    ratio,
    fit,
    class: customClassName,
    ...rest
  }: VideoThumbnailProps = $props();

  const motion = useReducedMotion();

  let root = $state<HTMLDivElement | null>(null);
  let video = $state<HTMLVideoElement | null>(null);
  let erroredSource = $state<string | undefined>(undefined);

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

  // The thumbnail sits under a stretched link inside a grid item, which takes the pointer over
  // it, so the item is the host. Outside one the thumbnail is its own host.
  $effect(() => {
    if (!previewOnHover || root === null || video === null) return;
    const host = root.closest<HTMLElement>('.cinder-grid-list__item') ?? root;
    const element = video;

    const start = (): void => {
      if (motion.current || unavailable) return;
      // play() rejects when the browser blocks or aborts playback; the element's own pause and
      // error events carry the resulting state.
      void element.play()?.catch(() => {});
    };
    const stop = (): void => {
      element.pause();
      if (!seekToPosterFrame(element, posterTime ?? 0) && element.currentTime !== 0) {
        element.currentTime = 0;
      }
    };
    // Focus moving between controls inside the host keeps the preview running.
    const stopUnlessFocusStaysInside = (event: FocusEvent): void => {
      if (event.relatedTarget instanceof Node && host.contains(event.relatedTarget)) return;
      stop();
    };

    host.addEventListener('pointerenter', start);
    host.addEventListener('focusin', start);
    host.addEventListener('pointerleave', stop);
    host.addEventListener('focusout', stopUnlessFocusStaysInside);
    return () => {
      host.removeEventListener('pointerenter', start);
      host.removeEventListener('focusin', start);
      host.removeEventListener('pointerleave', stop);
      host.removeEventListener('focusout', stopUnlessFocusStaysInside);
      if (!element.paused) stop();
    };
  });
</script>

<div
  {...rest}
  bind:this={root}
  class={classNames('cinder-video-thumbnail', customClassName)}
  data-cinder-fit={fit}
  data-cinder-unavailable={unavailable ? '' : undefined}
  style:aspect-ratio={ratio}
>
  <video
    bind:this={video}
    class="cinder-video-thumbnail__media"
    src={playable ? src : undefined}
    {poster}
    muted
    playsinline
    preload="metadata"
    aria-label={label === '' ? undefined : label}
    aria-hidden={label === '' ? 'true' : undefined}
    onloadedmetadata={showPosterFrame}
    onerror={() => {
      erroredSource = src;
    }}
  ></video>
</div>
