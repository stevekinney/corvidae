import type { HTMLAttributes } from 'svelte/elements';

import type { FormAction } from '@lostgradient/foundation/utilities/form-action.ts';
import type { SectionLevel } from '@lostgradient/section/components/section/section.types.ts';

/**
 * A tier's call to action, such as "Start a trial": a link with `href`, or with `formAction` a
 * submit button in a form that posts. It takes exactly one of the two.
 */
export type PricingComparisonCallToAction = {
  /** The visible text of the link or button. */
  label: string;
} & (
  | {
      /** Where the link goes. */
      href: string;
      formAction?: never;
    }
  | {
      /** What the form posts, and where. */
      formAction: FormAction;
      href?: never;
    }
);

/** One plan, drawn as a column of the table and as a section of the stacked layout. */
export type PricingComparisonTier = {
  /** A unique, stable id. The `values` of each feature are keyed by it. A repeat is dropped. */
  id: string;
  /** The plan's name, such as "Team". */
  name: string;
  /** The price, rendered as given, such as "$29". */
  price: string;
  /** What the price covers, drawn beside it in smaller muted text, such as "/month". */
  period?: string;
  /** One line about who the plan is for. */
  description?: string;
  /** What chooses this plan: a link or a form. Without it the tier has neither. */
  callToAction?: PricingComparisonCallToAction;
  /** Marks the plan the page recommends. Only the first featured tier is kept. */
  featured?: boolean;
};

/** What a plan gives for one feature: `true` or `false`, or text such as "5 GB". */
export type PricingComparisonValue = boolean | string;

/** One feature, with what each tier gives for it. */
export type PricingComparisonFeature = {
  /** A unique, stable id within its group. A repeat is dropped. */
  id: string;
  /** The feature's name. It is the row header. */
  label: string;
  /** A short explanation, drawn under the label and read as part of the row header. */
  description?: string;
  /** What each tier gives, keyed by tier id. A tier missing here does not include the feature. */
  values: Record<string, PricingComparisonValue>;
};

/** A titled set of features. */
export type PricingComparisonGroup = {
  /** A unique, stable id. A repeat is dropped. */
  id: string;
  /** The group's title, drawn as a header row of the table. */
  label: string;
  /** The group's features, in reading order. A group with none is dropped. */
  features: PricingComparisonFeature[];
};

/** Props for the PricingComparison component. */
export type PricingComparisonProps = Omit<HTMLAttributes<HTMLElement>, 'class' | 'children'> & {
  /** Custom class merged with `.cinder-pricing-comparison`. */
  class?: string;
  /**
   * The table's caption. It is also the accessible name of the stacked layout used in a narrow
   * container.
   */
  caption: string;
  /**
   * Whether the caption is drawn. `false` keeps it in the table for assistive technology only.
   * @default false
   */
  captionVisible?: boolean;
  /** The plans, in column order. With none, nothing is drawn. */
  tiers: PricingComparisonTier[];
  /** The feature groups, in row order. */
  groups: PricingComparisonGroup[];
  /**
   * The heading level of each plan's name in the stacked layout. Pick the level under the
   * section's own title.
   * @default 3
   */
  headingLevel?: SectionLevel;
  /**
   * The visible label in the featured tier's header.
   * @default "Most popular"
   */
  featuredLabel?: string;
  /**
   * The text, hidden visually, of a feature a tier includes.
   * @default "Included"
   */
  includedLabel?: string;
  /**
   * The text, hidden visually, of a feature a tier does not include.
   * @default "Not included"
   */
  notIncludedLabel?: string;
  /**
   * Announced while a tier's `formAction` form is being sent.
   * @default "Submitting…"
   */
  loadingStatus?: string;
  /**
   * The heading, hidden visually, of the table's column of feature names.
   * @default "Features"
   */
  featuresLabel?: string;
};
