import type { Component } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

import type { SectionLevel } from '@lostgradient/section/components/section/section.types.ts';

/** One way to get in touch. */
export type ContactMethodItem = {
  /** A unique, stable id. A repeat is dropped. */
  id: string;
  /** An icon component, such as one from `@lucide/svelte`. It is drawn hidden from assistive technology. */
  icon: Component<{ size?: number; 'aria-hidden'?: 'true' }>;
  /** The method's name, such as "Email". It is the heading of its item. */
  title: string;
  /** One line of supporting text, such as the hours someone answers. */
  description?: string;
  /** The address, number or place, such as "hello@example.com". */
  value: string;
  /** Where `value` goes, such as a `mailto:` or `tel:` address. Without it `value` is plain text. */
  href?: string;
};

/** How the methods are laid out: one stacked column, or an auto-fitting grid. */
export type ContactMethodsLayout = 'list' | 'grid';

/** The heading level of each method's title, from `h2` to `h6`. */
export type ContactMethodsHeadingLevel = SectionLevel;

/** Props for the ContactMethods component. */
export type ContactMethodsProps = Omit<HTMLAttributes<HTMLElement>, 'class' | 'children'> & {
  /** Custom class merged with `.cinder-contact-methods`. */
  class?: string;
  /** The ways to get in touch, in reading order. With none, nothing is drawn. */
  items: ContactMethodItem[];
  /**
   * `list` stacks the methods in one column. `grid` sets them in as many columns as the
   * container has room for, and a short row stretches to fill it.
   * @default "list"
   */
  layout?: ContactMethodsLayout;
  /**
   * The heading level of each method's title. Pick the level under the section's own title.
   * @default 3
   */
  headingLevel?: ContactMethodsHeadingLevel;
};
