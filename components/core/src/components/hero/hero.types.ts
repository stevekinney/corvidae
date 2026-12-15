import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

/**
 * Where a Hero puts its media. `centered` centres the copy and stacks the media beneath it.
 * `split` puts the copy and the media side by side once the hero is wide enough, and stacks them
 * below that. `backdrop` lays the media behind the centred copy under a scrim in the page's colour.
 */
export type HeroLayout = 'centered' | 'split' | 'backdrop';

/** Which side of a `split` hero holds the media once the two sit side by side. */
export type HeroMediaPlacement = 'end' | 'start';

/** The surface a Hero draws: none, a faint accent tint, or soft accent glows at two corners. */
export type HeroTone = 'plain' | 'tint' | 'glow';

/** How a Hero frames its media: not at all, or inside a padded, bordered tray. */
export type HeroMediaFrame = 'none' | 'framed';

/** The level of a Hero's title: 1 when it opens the page, 2 when it sits under another heading. */
export type HeroHeadingLevel = 1 | 2;

/** Props for the Hero component. */
export type HeroProps = Omit<HTMLAttributes<HTMLElement>, 'class' | 'title'> & {
  /** Custom class merged with `.cinder-hero`. */
  class?: string;
  /** The display headline. It names the section for assistive technology. */
  title: string;
  /**
   * The title's heading level.
   * @default 1
   */
  headingLevel?: HeroHeadingLevel;
  /** One or two sentences under the title. */
  description?: string;
  /** A short line above the title in a rounded pill, such as a release note and its link. */
  announcement?: Snippet;
  /** The calls to action under the description: one primary Button, then quieter ones. */
  actions?: Snippet;
  /** A screenshot, photo, video, or code sample. In the `backdrop` layout it fills the hero. */
  media?: Snippet;
  /** Content after the actions, such as a line of small print or a row of customer logos. */
  children?: Snippet;
  /**
   * Where the media goes: `centered`, `split`, or `backdrop`.
   * @default "centered"
   */
  layout?: HeroLayout;
  /**
   * Which side of a `split` hero holds the media once the two sit side by side. The other
   * layouts ignore it.
   * @default "end"
   */
  mediaPlacement?: HeroMediaPlacement;
  /**
   * The surface the hero draws: `plain`, `tint`, or `glow`.
   * @default "plain"
   */
  tone?: HeroTone;
  /**
   * `framed` sets the media in a padded, bordered tray, as for an application screenshot. The
   * `backdrop` layout ignores it.
   * @default "none"
   */
  mediaFrame?: HeroMediaFrame;
};
