import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

/** Heading level of a section's title, from `h2` to `h6`. */
export type SectionLevel = 2 | 3 | 4 | 5 | 6;

/** Where a section's header sits: at the inline start, or centred above centred content. */
export type SectionAlign = 'start' | 'center';

/**
 * How large a section's header is. `default` suits a page inside an application; `large` heads a
 * section of a wide page with a 24px title, 20px in a column narrower than 30rem; `display` is a marketing page's
 * section intro, with a large title and a larger description.
 */
export type SectionSize = 'default' | 'large' | 'display';

/** Props for the Section component. */
export type SectionProps = Omit<HTMLAttributes<HTMLElement>, 'class' | 'children' | 'title'> & {
  /** The section's heading text. */
  title: string;
  /** Supporting line under the heading, in muted text. */
  description?: string;
  /** A short neutral line above the title, such as "Pricing" or "FAQ". It is grouped with the title in an `<hgroup>`. */
  eyebrow?: string;
  /**
   * Where the header sits. `center` centres the eyebrow, title, description and actions, and
   * stacks the actions under the description.
   * @default "start"
   */
  align?: SectionAlign;
  /**
   * The header's size. `large` sets a 24px title, 20px in a column narrower than 30rem.
   * `display` sets a larger title sized by the section's width, for a marketing page's section intro.
   * @default "default"
   */
  size?: SectionSize;
  /**
   * Heading level of the title. Pick the level that fits the page outline.
   * @default 2
   */
  level?: SectionLevel;
  /** Controls aligned with the heading, such as an "Add" or "See all" button. They never make the header taller than its title. */
  actions?: Snippet;
  /** The section's content. Children never shrink inside a flex or scroll parent. */
  children?: Snippet;
  /** Custom class merged with `.cinder-section`. */
  class?: string;
};
