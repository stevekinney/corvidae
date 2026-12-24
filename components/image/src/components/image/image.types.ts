import type { Snippet } from 'svelte';
import type { HTMLImgAttributes } from 'svelte/elements';
/** Values accepted by `fit`. */
export type ImageFit = 'contain' | 'cover' | 'fill' | 'none' | 'scale-down';

/** Values accepted by `size`. */
export type ImageSize = 'icon' | 'avatar' | 'small' | 'medium' | 'large' | 'header';

/** One `<source>` of the `<picture>` around an image. */
export type ImageSource = {
  /** Image URL, or a list of URLs with width or density descriptors. */
  srcset: string;
  /** MIME type, such as `image/avif`. A browser that cannot decode it skips the source. */
  type?: string;
  /** Slot widths for a `srcset` with width descriptors. */
  sizes?: string;
  /** Media query the source applies under, for a different crop at another width. */
  media?: string;
};

/**
 * Props for the Image component.
 *
 * A general-purpose `<img>` wrapper with `loading="lazy"` and `decoding="async"`
 * defaults, an aspect-ratio container, a blur-up placeholder for progressive
 * loading, and a fallback snippet rendered when the image errors. Distinct
 * from `Avatar`: this component does not render initials and has no concept
 * of a person's identity.
 *
 * `alt` is required with no default — consumers must make the
 * decorative-vs-meaningful choice explicitly. Pass `alt=""` for decorative
 * images.
 *
 * For above-the-fold hero images, override `loading="eager"` and pass
 * `fetchpriority="high"` (forwarded via rest props) so the browser
 * prioritizes the Largest Contentful Paint resource.
 */
export type ImageProps = Omit<
  HTMLImgAttributes,
  'alt' | 'src' | 'width' | 'height' | 'loading' | 'decoding' | 'onload' | 'onerror' | 'class'
> & {
  /** Image source URL. */
  src: string;
  /**
   * Alternative text. Required with no default — pass `alt=""` explicitly for
   * decorative images so the choice is intentional, not silent.
   */
  alt: string;
  /**
   * Alternative formats or crops, drawn as `<source>` elements in a `<picture>` before the
   * `<img>`. The browser takes the first it supports, and falls back to `src`.
   */
  sources?: ImageSource[];
  /** Native pixel width. */
  width?: number;
  /** Native pixel height. */
  height?: number;
  /**
   * CSS aspect-ratio applied to the wrapper (e.g. `'16 / 9'`) so layout is
   * stable while the image loads. Omitted, a `width` and `height` together set it to their
   * proportions, so a source that fails to load keeps the box the image would have had.
   */
  ratio?: string;
  /**
   * How the image fills its box, mapped onto CSS `object-fit`. Omitted, the
   * image covers the box (`cover`).
   */
  fit?: ImageFit;
  /**
   * Token-based dimensions. `icon` and `avatar` are squares; `small`,
   * `medium`, and `large` set the width and let `ratio` or the image's own
   * proportions set the height; `header` spans the container at a banner
   * height. Omitted, the image keeps its natural, container-driven size.
   */
  size?: ImageSize;
  /** Loading strategy. Default `lazy`. Override to `eager` for above-the-fold images. */
  loading?: 'lazy' | 'eager';
  /** Decoding hint. Default `async`. */
  decoding?: 'async' | 'sync' | 'auto';
  /**
   * Low-resolution image source (typically a base64 data URI) shown as a
   * pixelated background while the main image loads. Fades out once the
   * `<img>` fires `load`.
   */
  placeholder?: string;
  /** Additional class names merged with `.cinder-image`. */
  class?: string;
  /** Rendered in place of the `<img>` when it fails to load. */
  fallback?: Snippet;
  /** The `<img>` element's own `load` event, passed on after internal state updates. */
  onload?: (event: Event) => void;
  /** The `<img>` element's own `error` event, passed on after internal state updates. */
  onerror?: (event: Event) => void;
};
