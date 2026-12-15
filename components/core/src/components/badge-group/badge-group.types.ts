import type { HTMLAnchorAttributes, HTMLAttributes } from 'svelte/elements';

/** The colour of the inner badge. */
export type BadgeGroupTone = 'accent' | 'neutral' | 'success' | 'warning' | 'danger';

/** Which end of the pill holds the badge. */
export type BadgeGroupPlacement = 'start' | 'end';

/** The size of the pill. */
export type BadgeGroupSize = 'sm' | 'md';

type BadgeGroupCommonProps = {
  /** Custom class merged with `.cinder-badge-group`. */
  class?: string;
  /** A short label drawn as a badge, such as "New". */
  badge: string;
  /** The message beside the badge. */
  message: string;
  /**
   * The colour of the badge. The pill itself stays a light neutral surface.
   * @default 'accent'
   */
  tone?: BadgeGroupTone;
  /**
   * Which end of the pill holds the badge. The accessible name reads the badge first either way.
   * @default 'start'
   */
  badgePlacement?: BadgeGroupPlacement;
  /**
   * The size of the pill and its badge.
   * @default 'md'
   */
  size?: BadgeGroupSize;
};

/** A pill that is one link: it takes anchor attributes and ends in a decorative arrow. */
type BadgeGroupLinkProps = BadgeGroupCommonProps &
  Omit<HTMLAnchorAttributes, 'class' | 'children' | 'href'> & {
    /** Where the whole pill links to. */
    href: string;
  };

/** A pill that is plain text: it is not focusable. */
type BadgeGroupStaticProps = BadgeGroupCommonProps &
  Omit<HTMLAttributes<HTMLSpanElement>, 'class' | 'children'> & {
    href?: undefined;
  };

/** Props for the BadgeGroup component. */
export type BadgeGroupProps = BadgeGroupLinkProps | BadgeGroupStaticProps;
