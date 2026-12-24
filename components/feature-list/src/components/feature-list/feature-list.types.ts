import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

import type { SectionLevel } from '@lostgradient/section/components/section/section.types.ts';

/** One of the links under a feature's description. */
export type FeatureListLink = {
  /** The visible text of the link. The feature's title is added to its accessible name. */
  label: string;
  /** Where the link goes. */
  href: string;
};

/** One product feature. */
export type FeatureListItem = {
  /** A unique, stable id. A repeat is dropped. */
  id: string;
  /** The feature's name. It is the heading of its item. */
  title: string;
  /** One or two sentences about the feature. */
  description: string;
  /** An icon, such as a `@lucide/svelte` icon rendered in a snippet. It is decorative. */
  icon?: Snippet;
  /** Where "Learn more" goes. Without it the item has no link. */
  href?: string;
  /**
   * The visible text of the link. The feature's title is added to its accessible name.
   * @default "Learn more"
   */
  linkLabel?: string;
  /** Where the title goes. With it the title is a link. */
  titleHref?: string;
  /**
   * Several links under the description, in order. A non-empty list is drawn instead of `href` and
   * `linkLabel`.
   */
  links?: FeatureListLink[];
};

/** How the features are laid out: title-led blocks in columns, or compact run-in lines. */
export type FeatureListPresentation = 'grid' | 'list';

/** How many columns a `grid` fills at most. */
export type FeatureListColumns = 2 | 3 | 4;

/** How an item's icon is drawn: in an accent-tinted tile above the title, or inline before it. */
export type FeatureListIconStyle = 'tile' | 'inline';

/** The heading level of each feature's title, from `h2` to `h6`. */
export type FeatureListHeadingLevel = SectionLevel;

/** Props for the FeatureList component. */
export type FeatureListProps = Omit<HTMLAttributes<HTMLElement>, 'class' | 'children'> & {
  /** Custom class merged with `.cinder-feature-list`. */
  class?: string;
  /** The features, in reading order. */
  items: FeatureListItem[];
  /**
   * `grid` sets each feature as a title-led block in columns. `list` stacks compact items whose
   * title runs in before the description on one line, for use beside a screenshot.
   * @default "grid"
   */
  presentation?: FeatureListPresentation;
  /**
   * The most columns a `grid` fills; it has fewer as its container narrows. A `list` ignores it.
   * @default 3
   */
  columns?: FeatureListColumns;
  /**
   * `tile` draws each icon in a small accent-tinted rounded square; `inline` draws a small accent
   * icon before the title.
   * @default "tile"
   */
  iconStyle?: FeatureListIconStyle;
  /**
   * The heading level of each feature's title. Pick the level under the section's own title.
   * @default 3
   */
  headingLevel?: FeatureListHeadingLevel;
};
