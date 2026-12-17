import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

/** One logo in a LogoCloud. */
export type LogoCloudLogo = {
  /** A stable key for the logo, unique within `logos`. */
  id: string;
  /**
   * The logo's image address. A data URI or any other image source works. An image keeps its own
   * colours in both themes, so give it a mid-tone mark that holds at least 3:1 on the light and
   * the dark surface; a dark-on-light only mark nearly vanishes in dark mode.
   */
  src: string;
  /**
   * The company's name. It is the image's text alternative, and the link's accessible name when
   * the logo has an `href`.
   */
  alt: string;
  /** Makes the logo a link, such as to a case study. */
  href?: string;
  /** The image's intrinsic width, which with `height` lets the page reserve its space. */
  width?: number;
  /** The image's intrinsic height. */
  height?: number;
};

/**
 * How a LogoCloud arranges its logos. `row` is one wrapping row. `grid` is equal cells on a faint
 * inset surface. `split` puts the caption and the children at the inline start and the logos in a
 * two-column grid at the inline end once the cloud is wide enough, and stacks them below that.
 */
export type LogoCloudLayout = 'row' | 'grid' | 'split';

/** Where a `row` LogoCloud puts its caption and its logos: centred, or at the inline start. */
export type LogoCloudAlign = 'center' | 'start';

/** The number of columns in a `grid` LogoCloud once it is wide enough. */
export type LogoCloudColumns = 2 | 3 | 4 | 5 | 6;

/** Props for the LogoCloud component. */
export type LogoCloudProps = Omit<HTMLAttributes<HTMLDivElement>, 'class' | 'children'> & {
  /** Custom class merged with `.cinder-logo-cloud`. */
  class?: string;
  /** The logos, in reading order. They are drawn at one uniform height so they read as one set. */
  logos: LogoCloudLogo[];
  /** The line above or beside the logos, such as "Trusted by teams at". It names the list. */
  caption?: string;
  /** Content after the caption, such as a title, a description and actions. It suits the `split` layout. */
  children?: Snippet;
  /**
   * How the logos are arranged: `row`, `grid` or `split`.
   * @default "row"
   */
  layout?: LogoCloudLayout;
  /**
   * Where the `row` layout puts the caption and the logos: `center` or `start`. The other layouts
   * ignore it.
   * @default "center"
   */
  align?: LogoCloudAlign;
  /**
   * How many columns a `grid` has once it is wide enough, from 2 to 6; it uses fewer in a narrow
   * space, and never more columns than logos. The other layouts ignore it.
   * @default 4
   */
  columns?: LogoCloudColumns;
};
