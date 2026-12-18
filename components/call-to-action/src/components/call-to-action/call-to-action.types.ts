import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

/**
 * How a CallToAction arranges its copy, actions and media. `stacked` puts everything in one
 * start-aligned column. `centered` centres the copy and the actions. `justified` puts the copy at
 * the inline start and the actions at the inline end once the section is wide enough, and stacks
 * them below that. `split` puts the copy beside the media once the section is wide enough, and
 * stacks them below that, copy first.
 */
export type CallToActionLayout = 'stacked' | 'centered' | 'justified' | 'split';

/**
 * The surface a CallToAction draws: none, a faint accent tint across its full width, or a rounded,
 * bordered card on a faint accent tint with a soft accent glow, inset from the edges.
 */
export type CallToActionTone = 'plain' | 'tint' | 'panel';

/** The level of a CallToAction's title: 2 when it closes a page, 3 or 4 when it sits deeper. */
export type CallToActionHeadingLevel = 2 | 3 | 4;

/** Props for the CallToAction component. */
export type CallToActionProps = Omit<
  HTMLAttributes<HTMLElement>,
  'class' | 'title' | 'children'
> & {
  /** Custom class merged with `.cinder-call-to-action`. */
  class?: string;
  /** The headline, a short ask. It names the section for assistive technology. */
  title: string;
  /**
   * The title's heading level.
   * @default 2
   */
  headingLevel?: CallToActionHeadingLevel;
  /** One or two sentences under the title. */
  description?: string;
  /** The calls to action: one primary Button, then quieter ones, or a short form. */
  actions?: Snippet;
  /** A screenshot or illustration, drawn beside the copy in the `split` layout and under it otherwise. */
  media?: Snippet;
  /** Small print under the actions, such as a line about pricing or privacy. */
  children?: Snippet;
  /**
   * How the copy, actions and media are arranged: `stacked`, `centered`, `justified` or `split`.
   * @default "centered"
   */
  layout?: CallToActionLayout;
  /**
   * The surface the section draws: `plain`, `tint` or `panel`.
   * @default "plain"
   */
  tone?: CallToActionTone;
};
