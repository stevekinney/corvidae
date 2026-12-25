import type { Component, Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

export type FooterLink = {
  id: string;
  label: string;
  href: string;
};

/**
 * An icon-only link to a social profile, drawn in the legal row. The `label` names the link for
 * assistive technology, since the icon alone carries no text.
 */
export type FooterSocialLink = {
  /** A stable key for the link, unique within `social`. */
  id: string;
  /** The link's accessible name, such as "Acme on GitHub". */
  label: string;
  /** Where the link goes, such as the company's profile on that network. */
  href: string;
  /** An icon component, such as one from `@lucide/svelte`. It is drawn hidden from assistive technology. */
  icon: Component<{ size?: number; 'aria-hidden'?: 'true' }>;
};

/**
 * How a Footer lays out its content. `columns` puts the brand at the inline start and the link
 * groups beside it. `centered` is a simple footer: an optional brand, one centred row of links,
 * the social icons, then the copyright.
 */
export type FooterLayout = 'columns' | 'centered';

export type FooterGroup = {
  id: string;
  title: string;
  links: FooterLink[];
};

export type FooterProps = Omit<HTMLAttributes<HTMLElement>, 'children' | 'class'> & {
  /** Optional brand/title text rendered in the first column. */
  brand?: string;
  /** Optional supporting copy rendered under brand. */
  description?: string;
  /** Link groups rendered as columns in the main area. */
  groups?: FooterGroup[];
  /** Additional links rendered in the legal row. */
  legalLinks?: FooterLink[];
  /** Copyright text in the legal row. */
  copyright?: string;
  /** Accessible label for the footer landmark. */
  label?: string;
  /** A logo, such as an `Image` or an inline SVG, drawn above the `brand` text in the brand column. */
  logo?: Snippet;
  /** Icon-only links to social profiles, drawn at the inline end of the legal row. */
  social?: FooterSocialLink[];
  /**
   * Extra content such as a `NewsletterSignup` or a short call to action. In the `columns` layout
   * it ends the main region: a column of its own once the footer is wide enough, and below the
   * link groups on a narrow footer. In the `centered` layout it sits under the row of links.
   */
  aside?: Snippet;
  /**
   * How the footer lays out its content: `columns` or `centered`. The `centered` layout draws one
   * row of links: every link of every group, in order, followed by the legal links. Group titles
   * are not drawn.
   * @default "columns"
   */
  layout?: FooterLayout;
  /**
   * Draws a line across the footer's top and above its legal row. Set `false` for a footer with
   * neither. Its surface then sets it apart only from a page of another color; on a page of the
   * same color, as in the default light theme, only space does, and the page supplies that space.
   *
   * @default true
   */
  divided?: boolean;
  /** Additional classes merged on the root element. */
  class?: string;
};
