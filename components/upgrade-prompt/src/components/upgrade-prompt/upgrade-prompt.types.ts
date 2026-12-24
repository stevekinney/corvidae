import type { CardHeadingLevel } from '@lostgradient/card/components/card/card.types.ts';
import type {
  DataAttributes,
  PadUnion,
  WithoutDataAttributes,
} from '@lostgradient/foundation/_internal/union-props.ts';
import type { FormAction } from '@lostgradient/foundation/utilities/form-action.ts';
import type { HTMLAttributes } from 'svelte/elements';

/** A block for a page, or a single row inside one. */
export type UpgradePromptLayout = 'block' | 'row';

// `data-*` is stripped here and restored once outside the union, which keeps the published type out
// of TS2590 (COR-239; see `union-props.ts`).
type SharedHtmlAttributes = WithoutDataAttributes<
  Omit<HTMLAttributes<HTMLDivElement>, 'class' | 'children' | 'title'>
>;

type UpgradePromptDestination =
  | {
      /** Where the upgrade link goes. Not allowed with `formAction`. */
      href: string;
      formAction?: never;
    }
  | {
      /** What the upgrade form posts, and where. Not allowed with `href`. */
      formAction: FormAction;
      href?: never;
    };

/** Props for the UpgradePrompt component. */
export type UpgradePromptProps = SharedHtmlAttributes &
  DataAttributes &
  PadUnion<UpgradePromptDestination> & {
    /** Custom class merged with `.cinder-upgrade-prompt`. */
    class?: string;
    /** What is locked, such as "Exports are a Pro feature". */
    title: string;
    /** Why, in a sentence. */
    reason: string;
    /** The name of the plan that opens the feature. */
    planName: string;
    /** That plan's price as text, such as "$29 / month". It is shown as given, with a period after a slash set small and muted. */
    price: string;
    /**
     * The level of the title's heading.
     * @default 3
     */
    headingLevel?: CardHeadingLevel;
    /**
     * `block` is a panel for a page; `row` is a single line that wraps when it is narrow.
     * @default "block"
     */
    layout?: UpgradePromptLayout;
    /**
     * The words before the plan's name.
     * @default "Included in"
     */
    planLabel?: string;
    /**
     * The text of the link or button.
     * @default "Upgrade"
     */
    callToActionLabel?: string;
    /**
     * Announced while the form is being sent.
     * @default "Submitting…"
     */
    loadingStatus?: string;
  };

/** Cinder-specific props for the UpgradePrompt component, used by the schema generator. */
export interface UpgradePromptSchemaProps {
  /** What is locked, such as "Exports are a Pro feature". */
  title: string;
  /** Why, in a sentence. */
  reason: string;
  /** The name of the plan that opens the feature. */
  planName: string;
  /** That plan's price as text. It is shown as given, with a period after a slash set small and muted. */
  price: string;
  /** Where the upgrade link goes. Pass exactly one of `href` and `formAction`. */
  href?: string;
  /** What the upgrade form posts, and where. Pass exactly one of `href` and `formAction`. */
  formAction?: FormAction;
  /**
   * The level of the title's heading.
   * @default 3
   */
  headingLevel?: CardHeadingLevel;
  /**
   * `block` is a panel for a page; `row` is a single line that wraps when it is narrow.
   * @default "block"
   */
  layout?: UpgradePromptLayout;
  /**
   * The words before the plan's name.
   * @default "Included in"
   */
  planLabel?: string;
  /**
   * The text of the link or button.
   * @default "Upgrade"
   */
  callToActionLabel?: string;
  /**
   * Announced while the form is being sent.
   * @default "Submitting…"
   */
  loadingStatus?: string;
  /** Custom class merged with `.cinder-upgrade-prompt`. */
  class?: string;
}
