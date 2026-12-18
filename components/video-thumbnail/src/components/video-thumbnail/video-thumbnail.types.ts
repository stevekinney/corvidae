import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

import type { ImageFit } from '@lostgradient/image/components/image/image.types.ts';

/**
 * Props for the VideoThumbnail component.
 *
 * A muted, control-free `<video>` that stands in for an image: it shows one frame of the video,
 * and with `previewOnHover` plays on hover or focus. It is the video counterpart of `Image`, and
 * takes `ratio` and `fit` with the same meanings. Inside a `GridListItem` the preview follows the
 * whole item, because the item's stretched link takes the pointer over the thumbnail.
 */
export type VideoThumbnailProps = Omit<HTMLAttributes<HTMLDivElement>, 'class' | 'children'> & {
  /**
   * Media source. Only `https:`, `http:`, and `blob:` URLs load; any other scheme shows the
   * unavailable glyph, or `fallback`. No `#t=` fragment is added: use `posterTime` to choose the frame.
   */
  src: string;
  /**
   * Accessible name of the video, the counterpart of `Image`'s `alt`. Pass `label=""` for a
   * decorative thumbnail whose card already names the video.
   */
  label: string;
  /** Image shown until playback starts. With it set, `posterTime` does not seek. */
  poster?: string;
  /**
   * Second of the video to show, once its length is known, when no `poster` is set; also where a
   * preview rests when hover or focus ends. Defaults to the start for the resting position. A
   * negative, `NaN` or infinite value is ignored: nothing seeks and a preview rests on the start. A
   * value past the end of the video shows the last frame.
   */
  posterTime?: number;
  /**
   * Play the video while the pointer or focus is on the preview host, and pause it, back on
   * `posterTime`, when neither the pointer nor focus is on it. Touch never starts a preview. The
   * host is the closest `GridListItem` (the whole card, since its stretched link takes the pointer
   * over the thumbnail), else the closest link or button, else the thumbnail itself. Nothing plays
   * under `prefers-reduced-motion: reduce`.
   */
  previewOnHover?: boolean;
  /**
   * CSS aspect-ratio applied to the wrapper (e.g. `'16 / 9'`) so layout is stable while the
   * video loads and the unavailable fallback has a frame to fill.
   * @default "16 / 9"
   */
  ratio?: string;
  /**
   * Draw a play mark over the frame so the thumbnail reads as a video and not a still picture. It
   * steps aside while a hover preview is playing. Turn it off where the card around the
   * thumbnail already carries its own play control.
   * @default true
   */
  playGlyph?: boolean;
  /**
   * The video's length as the text to show in the corner, already formatted for the page (for
   * example `"3:20"`). Decoration only: the wrapper's `label` is the name, so put the length in
   * the `label` too if a screen reader should hear it.
   */
  duration?: string;
  /**
   * How the video fills its box, mapped onto CSS `object-fit`. Omitted, the video covers the box
   * (`cover`).
   */
  fit?: ImageFit;
  /**
   * Rendered in place of the `<video>` when the source is unavailable: a scheme other than
   * `https:`, `http:` or `blob:`, or a load error. Omitted, the inset shows a muted video-off
   * glyph. The wrapper keeps the `label` either way.
   */
  fallback?: Snippet;
  /** Additional class names merged with `.cinder-video-thumbnail`. */
  class?: string;
};
