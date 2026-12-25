/**
 * What a host says about one model call's or one period's usage. Every value is one a person may
 * see, and says how well it is known, in the words of the revision 2 semantic event. The host
 * converts its own events and records to these: the component fetches nothing, converts no wire
 * event and works out no price.
 */

/** How a known value was come by. */
export type UsageQuality = 'provider-reported' | 'estimated';

type Unknown = {
  readonly quality: 'unknown';
  readonly value?: never;
  readonly currency?: never;
  readonly unit?: never;
};

/**
 * A whole number of something, as canonical decimal digits or a non-negative `bigint`, so no digit
 * is lost. An unknown count has no number to pass by accident. Anything else reads as unknown, as
 * does a number with more than 100 digits before or after its point.
 */
export type UsageCount =
  { readonly quality: UsageQuality; readonly value: string | bigint } | Unknown;

/**
 * Money that was charged: canonical decimal digits, with an optional fraction, and a three-letter
 * currency code. A charge is never an estimate; a modeled price is a {@link UsageModeledValue}.
 */
export type UsageChargedAmount =
  | { readonly quality: 'provider-reported'; readonly value: string; readonly currency: string }
  | Unknown;

/** A modeled price. It is never a charge. */
export type UsageModeledValue =
  { readonly quality: 'estimated'; readonly value: string; readonly currency: string } | Unknown;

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
  | Unknown;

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

/** Whether the sender says something holds a call to the limit, or only watches it. */
export type UsageEnforcement = 'enforced' | 'observed' | 'unknown';

type UsageLimitDescription = {
  /** Untrusted display text, such as "Weekly allowance". Blank, the entry has no heading. */
  readonly label: string;
  /** The period the limit covers, in words, such as "5 hours". */
  readonly window?: string | undefined;
  /** Epoch milliseconds. Left out when the host does not know it. */
  readonly resetsAt?: number | undefined;
  readonly enforcement?: UsageEnforcement | undefined;
};

/** A provider's own quota. */
export type UsageQuota = UsageLimitDescription &
  UsageAllowance & {
    /** When the figures were observed, in epoch milliseconds. */
    readonly observedAt?: number | undefined;
  };

/** A budget the person or their organization set. Its enforcement is said even when unknown. */
export type UsageBudget = UsageLimitDescription & UsageAllowance;

type UsageChargedCharge = {
  readonly kind: 'charged';
  /** One for each currency. They are never added together. */
  readonly amounts: readonly UsageChargedAmount[];
};

/**
 * What was charged, by who pays: a subscription, a person's own key, platform billing, or nobody
 * for a local model. Only a subscription can cover a call, and a local model has no charge. Left
 * out, no money row suggests one.
 */
export type UsageFunding =
  | {
      readonly billing: 'plan';
      readonly charge?:
        | UsageChargedCharge
        | { readonly kind: 'covered-by-plan' }
        | { readonly kind: 'unpriced' }
        | undefined;
    }
  | {
      readonly billing: 'api-key' | 'platform' | 'unknown';
      readonly charge?: UsageChargedCharge | { readonly kind: 'unpriced' } | undefined;
    }
  | { readonly billing: 'none'; readonly charge?: never };

export type UsageBilling = UsageFunding['billing'];

/** Where the sender says it ran. */
export type UsageRuntime = 'local' | 'hosted' | 'customer-managed' | 'unknown';

export type UsageRecord = UsageFunding & {
  /** Untrusted display text. */
  readonly model?: string | undefined;
  readonly runtime: UsageRuntime;
  readonly tokens?: UsageTokens | undefined;
  /** One for each currency. */
  readonly modeledRetailValues?: readonly UsageModeledValue[] | undefined;
  readonly quotas?: readonly UsageQuota[] | undefined;
  readonly budgets?: readonly UsageBudget[] | undefined;
  /** Present, the figures cover only part of the whole. `covered` says which part. */
  readonly partial?: { readonly covered: string } | undefined;
  /** The host replaced an earlier value. */
  readonly corrected?: boolean | undefined;
};

/** Why the figures are missing, or may be behind. */
export type UsageStatus = 'loading' | 'delayed' | 'empty' | 'failed';

export type UsageBreakdownCopy = {
  readonly tokensHeading: string;
  readonly costHeading: string;
  readonly quotaHeading: string;
  readonly budgetHeading: string;
  /** Said once, before the figures. */
  readonly figuresNote: string;
  readonly model: string;
  readonly billingSource: string;
  readonly billingLabel: (billing: UsageBilling) => string;
  readonly reportedLocation: string;
  readonly runtimeLabel: (runtime: UsageRuntime) => string;
  readonly input: string;
  readonly cachedInput: string;
  readonly output: string;
  readonly reasoning: string;
  readonly total: string;
  readonly charge: string;
  readonly modeledRetailValue: string;
  readonly coveredByPlan: string;
  readonly unpriced: string;
  readonly unknown: string;
  /** A value that is estimated. A reported one stands alone. */
  readonly estimated: (value: string) => string;
  readonly quantity: (
    value: string,
    unit: 'tokens' | 'requests' | 'credits',
    one: boolean,
  ) => string;
  /** The line above a bar of what was used. */
  readonly usedOf: (used: string, limit: string) => string;
  /** The line above a bar of what remains. */
  readonly leftOf: (remaining: string, limit: string) => string;
  /** The line above a bar of a stated share. */
  readonly shareLeft: (percent: string) => string;
  readonly used: string;
  readonly remaining: string;
  readonly limit: string;
  readonly window: string;
  readonly observedAt: string;
  readonly resets: string;
  readonly enforcement: string;
  readonly enforcementLabel: (enforcement: UsageEnforcement) => string;
  readonly limitReached: string;
  /** Says the figures are partial, and comes before what they cover. */
  readonly partialCovers: string;
  /** Says the figures are partial when the host does not say what they cover. */
  readonly partial: string;
  readonly partialMissing: string;
  readonly corrected: string;
  /** `keptFigures` says a late or failed load still shows the figures the host had. */
  readonly statusLabel: (status: UsageStatus, keptFigures?: boolean) => string;
  /** For a status this component does not know. */
  readonly statusUnknown: string;
};

/**
 * With nothing loaded yet, or nothing recorded, there are no figures to pass. A delayed or failed
 * load may keep the figures the host already has.
 */
type UsageContent =
  | {
      /** Left out with no `status`, the breakdown says nothing was recorded. */
      readonly status?: 'delayed' | 'failed' | undefined;
      usage?: UsageRecord | undefined;
    }
  | { readonly status: 'loading' | 'empty'; usage?: never };

export type UsageBreakdownProps = {
  /** The accessible name of the whole breakdown. */
  label: string;
  /** The level of the section headings. Entry headings are one level below. */
  headingLevel?: 2 | 3 | 4 | 5 | undefined;
  /** An IANA zone for every time shown, such as "UTC". Left out, the viewer's zone. */
  timeZone?: string | undefined;
  copy?: Partial<UsageBreakdownCopy> | undefined;
} & UsageContent;
