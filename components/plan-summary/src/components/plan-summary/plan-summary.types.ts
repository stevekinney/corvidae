import type { CardHeadingLevel } from '@lostgradient/card/components/card/card.types.ts';
import type { FormAction } from '@lostgradient/foundation/utilities/form-action.ts';
import type { HTMLAttributes } from 'svelte/elements';

/** Where a person's plan stands. */
export type PlanStatus = 'active' | 'ending' | 'payment-problem' | 'processing' | 'ended';

/** A person's current plan, as the application formats it. */
export type PlanSummaryPlan = {
  /** The plan's name, such as "Pro". It is the summary's heading. */
  name: string;
  /** The price as text, such as "$29 / month". It is shown as given, with a period after a slash set small and muted. */
  price: string;
  /** Where the plan stands. */
  status: PlanStatus;
  /** When the plan renews or ends, as text the application formatted. */
  date?: string;
  /** What the plan includes. A repeat is dropped. */
  features: string[];
};

/**
 * The call to action of the empty state, such as "Choose a plan": a link with `href`, or with
 * `formAction` a submit button in a form that posts. It takes exactly one of the two.
 */
export type PlanSummaryCallToAction = {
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

/** Props for the PlanSummary component. */
export type PlanSummaryProps = Omit<HTMLAttributes<HTMLDivElement>, 'class' | 'children'> & {
  /** Custom class merged with `.cinder-plan-summary`. */
  class?: string;
  /** The current plan. Without it an empty state is shown. */
  plan?: PlanSummaryPlan;
  /** Where the manage button posts, such as to open a billing portal. Without it there is no button. */
  manageAction?: FormAction;
  /**
   * The manage button's text.
   * @default "Manage plan"
   */
  manageLabel?: string;
  /**
   * The level of the plan name's heading, and of the empty state's title.
   * @default 3
   */
  headingLevel?: CardHeadingLevel;
  /** The badge word for each status. A status left out keeps its default, such as "Payment problem". */
  statusLabels?: Partial<Record<PlanStatus, string>>;
  /**
   * The sentence under the badge, for a status and the plan's `date`. It replaces every default
   * sentence, such as "Renews on 3 March.".
   */
  statusDescription?: (status: PlanStatus, date: string | undefined) => string;
  /**
   * The label above the features.
   * @default "Included"
   */
  featuresLabel?: string;
  /**
   * The empty state's title.
   * @default "No plan"
   */
  emptyTitle?: string;
  /**
   * The empty state's text.
   * @default "Your plan, its price and its renewal date will show here."
   */
  emptyDescription?: string;
  /** The empty state's call to action. Without it the empty state has none. */
  emptyCallToAction?: PlanSummaryCallToAction;
  /**
   * Announced while a form is being sent.
   * @default "Submitting…"
   */
  loadingStatus?: string;
};

/** Cinder-specific props for the PlanSummary component, used by the schema generator. */
export interface PlanSummarySchemaProps {
  /** The current plan. Without it an empty state is shown. */
  plan?: PlanSummaryPlan;
  /** Where the manage button posts. Without it there is no button. */
  manageAction?: FormAction;
  /**
   * The manage button's text.
   * @default "Manage plan"
   */
  manageLabel?: string;
  /**
   * The level of the plan name's heading, and of the empty state's title.
   * @default 3
   */
  headingLevel?: CardHeadingLevel;
  /** The badge word for each status. A status left out keeps its default. */
  statusLabels?: Partial<Record<PlanStatus, string>>;
  /**
   * The label above the features.
   * @default "Included"
   */
  featuresLabel?: string;
  /**
   * The empty state's title.
   * @default "No plan"
   */
  emptyTitle?: string;
  /**
   * The empty state's text.
   * @default "Your plan, its price and its renewal date will show here."
   */
  emptyDescription?: string;
  /** The empty state's call to action. Without it the empty state has none. */
  emptyCallToAction?: PlanSummaryCallToAction;
  /**
   * Announced while a form is being sent.
   * @default "Submitting…"
   */
  loadingStatus?: string;
  /** Custom class merged with `.cinder-plan-summary`. */
  class?: string;
}
