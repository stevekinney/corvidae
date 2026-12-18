import type { HTMLAttributes } from 'svelte/elements';

import type { FooterSocialLink } from '@lostgradient/footer/components/footer/footer.types.ts';
import type { SectionLevel } from '@lostgradient/section/components/section/section.types.ts';

/** How the person is pictured: a large circular avatar, or a rectangular portrait photo. */
export type PersonCardMedia = 'avatar' | 'portrait';

/** Whether the picture sits above the text (`stacked`) or beside it (`horizontal`). */
export type PersonCardLayout = 'stacked' | 'horizontal';

/** How a stacked card aligns its picture and text. */
export type PersonCardAlign = 'center' | 'start';

/** The heading level of the person's name, from `h2` to `h6`. */
export type PersonCardHeadingLevel = SectionLevel;

/** An icon-only link to a profile. It has the shape of a Footer's social link. */
export type PersonCardLink = FooterSocialLink;

/** Props for the PersonCard component. */
export type PersonCardProps = Omit<HTMLAttributes<HTMLElement>, 'class' | 'children'> & {
  /** Custom class merged with `.cinder-person-card`. */
  class?: string;
  /** The person's name. It is the card's heading and the source of the initials. */
  name: string;
  /** Their role, such as "Staff engineer". */
  role?: string;
  /** A short biography. */
  bio?: string;
  /** A photo URL, used by both `media` modes. Without it, the person's initials stand in. */
  avatarSrc?: string;
  /**
   * `avatar` draws a large circular avatar; `portrait` draws a rectangular photo at a fixed 4 / 5
   * ratio.
   * @default "avatar"
   */
  media?: PersonCardMedia;
  /** Icon-only links to the person's profiles, each named by its `label`. A repeated id is dropped. */
  links?: PersonCardLink[];
  /**
   * `stacked` puts the picture above the text; `horizontal` puts it beside the text, and stacks
   * again when the card is narrower than about 20rem.
   * @default "stacked"
   */
  layout?: PersonCardLayout;
  /**
   * How a stacked card aligns its picture and text. Omitted, a stacked avatar card centres and
   * every other card starts. A horizontal card always starts.
   */
  align?: PersonCardAlign;
  /**
   * The heading level of the name. Pick the level under the section's own title.
   * @default 3
   */
  headingLevel?: PersonCardHeadingLevel;
};
