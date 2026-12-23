import type { HTMLAttributes } from 'svelte/elements';

import type { ImageSource } from '@lostgradient/image/components/image/image.types.ts';

/** The person who wrote the article. */
export type ArticleHeaderAuthor = {
  /** The author's name. It is printed beside the avatar and gives the avatar its initials. */
  name: string;
  /** The author's role, such as "Staff engineer". */
  role?: string;
  /** A photo of the author. Without one, the avatar shows the name's initials. */
  avatarSrc?: string;
};

/** One topic the article is filed under. */
export type ArticleHeaderTag = {
  /** A stable key for the tag, so reordering the list keeps each tag's identity. */
  id: string;
  /** The tag's text, which is also the accessible name of its link. */
  label: string;
  /** Where the tag leads. With it the tag is a link; without it the tag is plain text. */
  href?: string;
};

/** The cover picture under the header. */
export type ArticleHeaderImage = {
  /** Image source URL. */
  src: string;
  /** Alternative text. The caption adds to it and never replaces it. */
  alt: string;
  /** A line under the picture, such as a credit or what it shows. */
  caption?: string;
  /** Alternative formats or crops, drawn as a `<picture>`, as `Image` takes them. */
  sources?: ImageSource[];
  /** Candidate URLs of the image with width or density descriptors. */
  srcset?: string;
  /** Slot widths for a `srcset` with width descriptors. */
  sizes?: string;
};

/** Where the header's text sits: at the inline start, or centred. */
export type ArticleHeaderAlign = 'start' | 'center';

/** The heading level of the title: 1 for the page's own article, 2 for one inside a page that has its own h1. */
export type ArticleHeaderHeadingLevel = 1 | 2;

/** Props for the ArticleHeader component. */
export type ArticleHeaderProps = Omit<HTMLAttributes<HTMLElement>, 'class' | 'title'> & {
  /** Custom class merged with `.cinder-article-header`. */
  class?: string;
  /** The article's title. */
  title: string;
  /**
   * The level of the title heading. A value other than 2 falls back to 1.
   * @default 1
   */
  headingLevel?: ArticleHeaderHeadingLevel;
  /** A category line above the title. */
  eyebrow?: string;
  /** The standfirst: one or two sentences under the title that say what the article is about. */
  description?: string;
  /** When the article was published, as an ISO date or date-time string. A value that does not parse draws nothing. */
  date?: string;
  /**
   * The BCP 47 locale the date is written in. Defaults to the surrounding locale context, then `en-US`.
   */
  locale?: string;
  /**
   * The IANA time zone the date is read in. Defaults to UTC for a date-only string, so the day never shifts, and to the viewer's zone otherwise.
   */
  timeZone?: string;
  /** How long the article takes to read, written by the caller, such as "8 min read". It is never computed. */
  readingTime?: string;
  /** Who wrote the article. The author is plain text, never a link. */
  author?: ArticleHeaderAuthor;
  /** The topics the article is filed under. A tag with an `href` is a link; the rest are plain badges. */
  tags?: ArticleHeaderTag[];
  /** The cover picture, drawn at the full width of the header as a figure with an optional caption. */
  image?: ArticleHeaderImage;
  /**
   * Where the header's text sits.
   * @default "center"
   */
  align?: ArticleHeaderAlign;
};
