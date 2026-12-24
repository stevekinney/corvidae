import type { HTMLAttributes } from 'svelte/elements';

import type { ImageSource } from '@lostgradient/image/components/image/image.types.ts';

/** The picture at the top, or inline start, of an article card. */
export type ArticleCardImage = {
  /** Image source URL. */
  src: string;
  /** Alternative text. Pass an empty string when the picture only decorates the title. */
  alt: string;
  /** Native pixel width, so the browser can reserve space before the image loads. */
  width?: number;
  /** Native pixel height, so the browser can reserve space before the image loads. */
  height?: number;
  /** Alternative formats or crops, drawn as a `<picture>`, as `Image` takes them. */
  sources?: ImageSource[];
  /** Candidate URLs of the image with width or density descriptors. */
  srcset?: string;
  /** Slot widths for a `srcset` with width descriptors. */
  sizes?: string;
};

/** The person who wrote a post. */
export type ArticleCardAuthor = {
  /** The author's name. It is printed beside the avatar and gives the avatar its initials. */
  name: string;
  /** The author's role, such as "Staff engineer". */
  role?: string;
  /** A photo of the author. Without one, the avatar shows the name's initials. */
  avatarSrc?: string;
};

/**
 * How the card is arranged: `stacked` puts the image above the text, `horizontal` puts it beside the text when the card is wide enough, `featured` is a larger card for a lead post, and `plain` draws no box and puts the date in a column of its own.
 */
export type ArticleCardLayout = 'stacked' | 'horizontal' | 'featured' | 'plain';

/** The heading level of the post title. Pick the level that fits the page's outline. */
export type ArticleCardHeadingLevel = 2 | 3 | 4;

/** Props for the ArticleCard component. */
export type ArticleCardProps = Omit<HTMLAttributes<HTMLElement>, 'class' | 'title'> & {
  /** Custom class merged with `.cinder-article-card`. */
  class?: string;
  /** The post's title. It is the card's heading and its accessible name. */
  title: string;
  /** Where the post lives. With it the title is the card's only link and its hit area covers the whole card; without it nothing in the card is interactive. */
  href?: string;
  /** A short summary of the post, clamped to a few lines so cards in a row stay level. */
  excerpt?: string;
  /** The post's picture, drawn at a fixed aspect ratio and cropped to fill it. */
  image?: ArticleCardImage;
  /** The post's category, drawn as a badge above the title. */
  category?: string;
  /** When the post was published, as an ISO date or date-time string. A value that does not parse draws nothing. */
  date?: string;
  /**
   * The BCP 47 locale the date is written in. Defaults to the surrounding locale context, then `en-US`.
   */
  locale?: string;
  /**
   * The IANA time zone the date is read in. Defaults to UTC for a date-only string, so the day never shifts, and to the viewer's zone otherwise.
   */
  timeZone?: string;
  /** How long the post takes to read, written by the caller, such as "6 min read". It is never computed. */
  readingTime?: string;
  /** Who wrote the post. The author is plain text, never a link. */
  author?: ArticleCardAuthor;
  /**
   * How the card is arranged.
   * @default "stacked"
   */
  layout?: ArticleCardLayout;
  /**
   * The level of the title heading. A value outside 2 to 4 falls back to 3.
   * @default 3
   */
  headingLevel?: ArticleCardHeadingLevel;
};
