import type { Component, Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

/** The colour family of a FeaturedIcon. */
export type FeaturedIconTone = 'accent' | 'neutral' | 'success' | 'warning' | 'danger';

/** How a FeaturedIcon is filled: a soft tint, a solid fill, or a bordered surface. */
export type FeaturedIconAppearance = 'soft' | 'solid' | 'outline';

/** The outline of a FeaturedIcon. */
export type FeaturedIconShape = 'square' | 'circle';

/** The box size of a FeaturedIcon. */
export type FeaturedIconSize = 'sm' | 'md' | 'lg' | 'xl';

type FeaturedIconBaseProps = Omit<HTMLAttributes<HTMLSpanElement>, 'class' | 'children'> & {
  /** Custom class merged with `.cinder-featured-icon`. */
  class?: string;
  /**
   * The colour family. Soft and outline icons take the tone's text colour; a solid icon takes its
   * solid fill with the contrasting glyph.
   * @default 'accent'
   */
  tone?: FeaturedIconTone;
  /**
   * Soft is a tinted fill, solid is a filled shape with a contrasting glyph, and outline is a
   * bordered surface.
   * @default 'soft'
   */
  appearance?: FeaturedIconAppearance;
  /**
   * A rounded square or a circle.
   * @default 'square'
   */
  shape?: FeaturedIconShape;
  /**
   * The box size; the glyph scales with it.
   * @default 'md'
   */
  size?: FeaturedIconSize;
  /**
   * An accessible name. Without it the icon is decorative and hidden from assistive technology;
   * with it the icon is an image named by the label.
   */
  label?: string;
};

/**
 * Props for the FeaturedIcon component. Pass the glyph as an `icon` component, or, when the caller
 * already holds a rendered glyph, as `children`.
 */
export type FeaturedIconProps = FeaturedIconBaseProps &
  (
    | {
        /** An icon component, such as one from `@lucide/svelte`. It is drawn hidden from assistive technology. */
        icon: Component<{ size?: number; 'aria-hidden'?: 'true' }>;
        children?: undefined;
      }
    | {
        icon?: undefined;
        /** An already rendered glyph, such as an `<svg>`, drawn in place of `icon`. */
        children: Snippet;
      }
  );
