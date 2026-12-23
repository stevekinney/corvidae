/**
 * What a host says about one model call's or one period's usage. Every value is one a person may
 * see, and says how well it is known. The host converts its own events and records to these: the
 * component fetches nothing, converts no wire event and works out no price.
 */

/** How a known value was come by. */
export type UsageQuality = 'measured' | 'estimated';

/**
 * A whole number of something, as canonical decimal digits or a non-negative `bigint`, so no digit
 * is lost. An unknown count has no number to pass by accident. Anything else reads as unknown.
 */
export type UsageCount =
  | { readonly quality: UsageQuality; readonly value: string | bigint }
  | { readonly quality: 'unknown'; readonly value?: never };

/** Money: canonical decimal digits, with an optional fraction, and a three-letter currency code. */
export type UsageAmount =
  | { readonly quality: UsageQuality; readonly value: string; readonly currency: string }
  | { readonly quality: 'unknown'; readonly value?: never; readonly currency?: never };

/** A modeled price. It is never a charge, so it cannot be called measured. */
export type UsageEstimate =
  | { readonly quality: 'estimated'; readonly value: string; readonly currency: string }
  | { readonly quality: 'unknown'; readonly value?: never; readonly currency?: never };

/** Cached input is part of input, and reasoning is part of output. Nothing here is added up. */
export type UsageTokens = {
  readonly input: UsageCount;
  readonly output: UsageCount;
  readonly cachedInput?: UsageCount | undefined;
  readonly reasoning?: UsageCount | undefined;
  /** Shown as stated. The component works out no total of its own. */
  readonly total?: UsageCount | undefined;
};

/** One quantity of an allowance, in its own unit. Two units never share a bar. */
export type UsageQuantity =
  | {
      readonly quality: UsageQuality;
      /** A whole number. */
      readonly value: string | bigint;
      readonly unit: 'tokens' | 'requests';
      readonly currency?: never;
    }
  | {
      readonly quality: UsageQuality;
      readonly value: string | bigint;
      readonly unit: 'credits';
      readonly currency?: never;
    }
  | {
      readonly quality: UsageQuality;
      readonly value: string;
      readonly unit: 'currency';
      readonly currency: string;
    }
  | {
      readonly quality: 'unknown';
      readonly value?: never;
      readonly unit?: never;
      readonly currency?: never;
    };

/** A share still left, from `"0"` to `"100"`, when that is all that was stated. */
export type UsageShare =
  | { readonly quality: UsageQuality; readonly percent: string }
  | { readonly quality: 'unknown'; readonly percent?: never };

/** Either a stated share, or amounts. A share never comes with invented amounts. */
export type UsageAllowance =
  | {
      readonly remainingShare: UsageShare;
      readonly used?: never;
      readonly remaining?: never;
      readonly limit?: never;
    }
  | {
      readonly remainingShare?: never;
      readonly used?: UsageQuantity | undefined;
      readonly remaining?: UsageQuantity | undefined;
      readonly limit?: UsageQuantity | undefined;
    };

/** Whether something holds a call to the limit, or only watches it. */
export type UsageEnforcement = 'enforced' | 'observed' | 'unknown';

type UsageLimitDescription = {
  /** Unique within its list. */
  readonly id: string;
  /** Untrusted display text, such as "Weekly allowance". */
  readonly label: string;
  /** The period the limit covers, in words, such as "5 hours". */
  readonly window?: string | undefined;
  /** Epoch milliseconds. Left out when the host does not know it. */
  readonly resetsAt?: number | undefined;
  readonly enforcement?: UsageEnforcement | undefined;
};

/** A provider's own quota. */
export type UsageQuota = UsageLimitDescription & UsageAllowance;

/** A budget the person or their organization set. Its enforcement is said even when unknown. */
export type UsageBudget = UsageLimitDescription & UsageAllowance;

/** What was charged. Left out of a record, no money row suggests a charge. */
export type UsageCharge =
  | {
      readonly kind: 'charged';
      /** One for each currency. They are never added together. */
      readonly amounts: readonly UsageAmount[];
    }
  | { readonly kind: 'covered-by-plan' }
  | { readonly kind: 'unpriced' };

/** Who pays: a subscription, a person's own key, platform billing, or nobody for a local model. */
export type UsageBilling = 'plan' | 'api-key' | 'platform' | 'none' | 'unknown';

/** Where the sender says it ran. */
export type UsageLocation = 'worker' | 'hosted' | 'unknown';

export type UsageRecord = {
  /** Untrusted display text. */
  readonly model?: string | undefined;
  readonly billing: UsageBilling;
  readonly ranOn: UsageLocation;
  readonly tokens?: UsageTokens | undefined;
  readonly charge?: UsageCharge | undefined;
  readonly retailEstimate?: readonly UsageEstimate[] | undefined;
  readonly quota?: readonly UsageQuota[] | undefined;
  readonly budget?: readonly UsageBudget[] | undefined;
  /** Present, the figures cover only part of the whole. `covered` says which part. */
  readonly partial?: { readonly covered: string } | undefined;
  /** The host replaced an earlier value. */
  readonly corrected?: boolean | undefined;
};

/** Why there may be nothing to show yet. */
export type UsageStatus = 'delayed' | 'empty' | 'failed';

export type UsageBreakdownCopy = {
  readonly detailsHeading: string;
  readonly tokensHeading: string;
  readonly costHeading: string;
  readonly quotaHeading: string;
  readonly budgetHeading: string;
  readonly model: string;
  readonly billingSource: string;
  readonly billingLabel: (billing: UsageBilling) => string;
  readonly reportedLocation: string;
  readonly locationLabel: (location: UsageLocation) => string;
  readonly input: string;
  readonly cachedInput: string;
  readonly output: string;
  readonly reasoning: string;
  readonly total: string;
  readonly charge: string;
  readonly retailEstimate: string;
  readonly coveredByPlan: string;
  readonly unpriced: string;
  readonly unknown: string;
  /** A known value and how it is known. */
  readonly stated: (value: string, quality: UsageQuality) => string;
  readonly quantity: (
    value: string,
    unit: 'tokens' | 'requests' | 'credits',
    one: boolean,
  ) => string;
  readonly used: string;
  readonly remaining: string;
  readonly limit: string;
  readonly window: string;
  readonly resets: string;
  readonly enforcement: string;
  readonly enforcementLabel: (enforcement: UsageEnforcement) => string;
  readonly standing: string;
  readonly limitReached: string;
  /** Says the figures are partial, and comes before what they cover. */
  readonly partialCovers: string;
  /** Says the figures are partial when the host does not say what they cover. */
  readonly partial: string;
  readonly partialMissing: string;
  readonly corrected: string;
  readonly statusLabel: (status: UsageStatus) => string;
};

export type UsageBreakdownProps = {
  /** The accessible name of the whole breakdown. */
  label: string;
  /** Left out with no `status`, the breakdown says nothing was recorded. */
  usage?: UsageRecord | undefined;
  /** Said above whatever `usage` holds. */
  status?: UsageStatus | undefined;
  /** The level of the section headings. Entry headings are one level below. */
  headingLevel?: 2 | 3 | 4 | 5 | undefined;
  copy?: Partial<UsageBreakdownCopy> | undefined;
};
