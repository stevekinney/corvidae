import type { CardHeadingLevel } from '@lostgradient/card/components/card/card.types.ts';
import type {
  DataAttributes,
  PadUnion,
  WithoutDataAttributes,
} from '@lostgradient/foundation/_internal/union-props.ts';
import type { FormAction } from '@lostgradient/foundation/utilities/form-action.ts';
import type { Snippet } from 'svelte';
import type { HTMLAnchorAttributes, HTMLAttributes } from 'svelte/elements';

// COR-239: keyof Props became too complex for TypeScript to represent (TS2590) once a consumer
// type-checked this published declaration under `skipLibCheck: false` — the root `Omit<
// HTMLAttributes<HTMLDivElement>, 'onselect'>` (which still carries the `data-*` index signature)
// was intersected with a two-arm CTA union with differing key sets. Fix: strip `data-*` from that
// shared attribute surface (`SharedHtmlAttributes`), restore it via a single non-distributed
// `DataAttributes` intersected once, and keep only the CTA-SPECIFIC fields inline inside the
// (padded) small union (this file previously had `PricingCardButtonCTA`/`PricingCardLinkCTA` as
// their own named aliases; naming them was measured to reintroduce TS2590 once combined with the
// shared attributes above — see `src/_internal/union-props.ts` and button.types.ts for the
// general mechanism). No prop was added, removed, widened, or narrowed — arbitrary `data-*` props
// are still accepted on every arm, exactly as before.
type SharedHtmlAttributes = WithoutDataAttributes<Omit<HTMLAttributes<HTMLDivElement>, 'onselect'>>;

type PricingCardDiscriminant =
  | {
      href?: undefined;
      /**
       * Called when the CTA is activated. Required when neither `href` nor `formAction` is set,
       * since the button then does nothing else. Optional beside either of them, where it runs as
       * well as the navigation or the form's submission, for example for analytics.
       */
      onPlanSelect: () => void;
      target?: never;
      rel?: never;
    }
  | {
      /**
       * When `href` is set, the CTA renders as an anchor (`<a href>`) instead of a
       * `<button>`. The outer card structure stays a fixed `<div>` — only the inner
       * CTA element swaps.
       */
      href: string;
      /**
       * Called when the CTA is activated. Required when neither `href` nor `formAction` is set,
       * since the button then does nothing else. Optional beside either of them, where it runs as
       * well as the navigation or the form's submission, for example for analytics.
       */
      onPlanSelect?: () => void;
      /** `target` for the CTA anchor. */
      target?: HTMLAnchorAttributes['target'];
      /** `rel` for the CTA anchor. */
      rel?: HTMLAnchorAttributes['rel'];
    }
  | {
      href?: undefined;
      /**
       * When set, the CTA is a submit button in a form that posts `fields` to `action`, so it works
       * before the page hydrates. Not allowed with `href`.
       */
      formAction: FormAction;
      /**
       * Called when the CTA is activated. Required when neither `href` nor `formAction` is set,
       * since the button then does nothing else. Optional beside either of them, where it runs as
       * well as the navigation or the form's submission, for example for analytics.
       */
      onPlanSelect?: () => void;
      target?: never;
      rel?: never;
    };

/** Props for the PricingCard component. */
export type PricingCardProps = SharedHtmlAttributes &
  DataAttributes &
  PadUnion<PricingCardDiscriminant> & {
    /** Plan name displayed as the card heading. */
    name: string;
    /** Price string, e.g. "$9/mo" or "Free". Include any currency symbol. A billing period written into the price (/mo) is set apart in the same small muted type as `period`, so cards read alike either way. */
    price: string;
    /**
     * The billing period, such as "/month", set beside the price in smaller, muted text. A short
     * period written into `price` after a slash ($9/mo) is split off the same way when `period`
     * is omitted.
     */
    period?: string;
    /** One line under the plan name that says who the plan is for. */
    description?: string;
    /**
     * The level of the plan name's heading.
     * @default 3
     */
    headingLevel?: CardHeadingLevel;
    /**
     * Marks the tier the page recommends: an accent border and ring, a primary call to action,
     * and a badge in the header. It is independent of `selected`, which marks the visitor's
     * current plan.
     * @default false
     */
    featured?: boolean;
    /**
     * The text of the badge a `featured` card shows in its header.
     * @default "Most popular"
     */
    featuredLabel?: string;
    /** List of feature strings to display. Rendered as a bulleted list. */
    features: string[];
    /** Label for the call-to-action button. */
    callToActionLabel: string;
    /**
     * The text of the flag a `selected` card shows in its header.
     * @default "Selected"
     */
    selectedLabel?: string;
    /**
     * Announced while a `formAction` form is being sent.
     * @default "Submitting…"
     */
    loadingStatus?: string;
    /**
     * Optional footnote or caveat displayed beneath the features list.
     * Use for legal disclaimers, billing notes, or conditional terms.
     * Rendered in a visually subdued style to distinguish it from the main feature list.
     * Accepts plain text or a snippet (e.g. a terms link). Snippet content is
     * rendered inside a `<p>` — emit phrasing content only (text, inline
     * formatting, links), never block elements.
     */
    caveat?: string | Snippet | undefined;
    /**
     * Whether this card represents the currently selected plan.
     * Sets `data-cinder-selected` and `aria-current="true"` on the root element. Word the
     * call to action as the current state, such as "Current plan", so it does not offer what the
     * visitor already has.
     */
    selected?: boolean;
    /** Merged with the root element's class list. */
    class?: string;
  };

/** Cinder-specific props for the PricingCard component, used by the schema generator. */
export interface PricingCardSchemaProps {
  /** Plan name displayed as the card heading. */
  name: string;
  /** Price string, e.g. "$9/mo" or "Free". */
  price: string;
  /** The billing period, such as "/month", set beside the price in smaller, muted text. */
  period?: string;
  /** One line under the plan name that says who the plan is for. */
  description?: string;
  /**
   * The level of the plan name's heading.
   * @default 3
   */
  headingLevel?: CardHeadingLevel;
  /**
   * Marks the tier the page recommends: an accent border and ring, a primary call to action, and
   * a badge in the header. Independent of `selected`, which marks the visitor's current plan.
   * @default false
   */
  featured?: boolean;
  /**
   * The text of the badge a `featured` card shows in its header.
   * @default "Most popular"
   */
  featuredLabel?: string;
  /** Feature strings to display in the bulleted list. */
  features: string[];
  /** Label for the call-to-action button. */
  callToActionLabel: string;
  /**
   * When set, the CTA renders as an anchor (`<a href>`) instead of a
   * `<button>`. The outer card structure stays a fixed `<div>` — only the
   * inner CTA element swaps.
   */
  href?: string;
  /** `target` for the CTA anchor. Only applied when `href` is set. */
  target?: HTMLAnchorAttributes['target'];
  /** `rel` for the CTA anchor. Only applied when `href` is set. */
  rel?: HTMLAnchorAttributes['rel'];
  /**
   * When set, the CTA is a submit button in a form that posts `fields` to `action`. Not allowed
   * with `href`.
   */
  formAction?: FormAction;
  /**
   * The text of the flag a `selected` card shows in its header.
   * @default "Selected"
   */
  selectedLabel?: string;
  /**
   * Announced while a `formAction` form is being sent.
   * @default "Submitting…"
   */
  loadingStatus?: string;
  /** Optional footnote or caveat beneath the features list; the runtime API also accepts a template-only snippet (e.g. a terms link). */
  caveat?: string | undefined;
  /**
   * Whether this card is the currently selected plan.
   * @default false
   */
  selected?: boolean;
  /** Custom class merged with `.cinder-pricing-card`. */
  class?: string;
}
