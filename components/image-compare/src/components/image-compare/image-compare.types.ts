import type { HTMLAttributes } from 'svelte/elements';

/** One of the two images an ImageCompare shows. */
export type ImageCompareImage = {
  /** The image's URL. */
  src: string;
  /** The image's text alternative. */
  alt: string;
  /** A short name for the version, such as "Round 2". The wipe's slider and its value text use it. */
  label: string;
  /** Words after the label in the side-by-side caption, such as "previous version". */
  caption?: string;
};

/** How ImageCompare lays the two images out. */
export type ImageCompareMode = 'side-by-side' | 'wipe' | 'difference';

/** How far the `before` image is shifted, in image pixels, to line it up with `after`. */
export type ImageCompareOffset = {
  /** Horizontal translation of the before image, positive to the right. */
  x: number;
  /** Vertical translation of the before image, positive down. */
  y: number;
};

/** Props for the ImageCompare component. */
export type ImageCompareProps = Omit<HTMLAttributes<HTMLDivElement>, 'class'> & {
  /** Custom class merged with `.cinder-image-compare`. */
  class?: string;
  /** The earlier image: the start pane side by side, the clipped layer in the wipe. */
  before: ImageCompareImage;
  /** The later image: the end pane side by side, the full layer under the wipe. */
  after: ImageCompareImage;
  /**
   * `side-by-side` shows the two in panes that scroll together, stacked when the container is
   * narrow. `wipe` overlays them, with `before` shown up to a divider the reader drags.
   * `difference` overlays them with difference blending so unchanged opaque pixels are black.
   * @default "side-by-side"
   */
  mode?: ImageCompareMode;
  /**
   * The wipe's position, from 0 (all `after`) to 1 (all `before`): the share of the frame's width
   * that shows `before`. Bindable. Values outside 0 to 1 are clamped.
   * @default 0.5
   */
  position?: number;
  /**
   * How far `before` is shifted, in pixels, to line it up with `after` in the wipe or difference. Side-by-side
   * panes are never shifted. Bindable.
   * @default { x: 0, y: 0 }
   */
  offset?: ImageCompareOffset;
};
