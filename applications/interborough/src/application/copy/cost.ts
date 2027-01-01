/**
 * The words that say what a run cost (COR-2525), wherever a cost is shown: reply details, the Run
 * page, the Runs list, a goal's row, and the command line. One amount is written one way in all of
 * them. A run with no cost, and none known to be missing, says nothing: there is no "$0.00" and no
 * dash for it. The words for who a run billed and where it ran are those of `UsageBreakdown`
 * (`@lostgradient/execution-controls/usage`), so both read alike, except for `none`, where a
 * provider with no key may not be a local model, so these claim less (COR-3266).
 */
export const COST_COPY = {
  /** The label beside a cost: a reply's usage, the Run page's facts, and the command line. */
  label: 'Cost',
  /** The Runs list's Cost column, which names itself for assistive technology. */
  column: 'Cost',
  /** What an amount under one cent says. */
  underOneCent: '< $0.01',
  /** What a floor says when the known amount is under one cent. */
  partialUnderOneCent: 'Known costs total less than $0.01',
  /** {@link partialUnderOneCent} in the middle of a sentence. */
  partialUnderOneCentInSentence: 'known costs total less than $0.01',
  /** What a run that used no API key costs when no provider charged: an answer, not a price. */
  nothingBilled: 'Nothing billed',
  /** {@link nothingBilled} in the middle of a sentence. */
  nothingBilledInSentence: 'nothing billed',
  /**
   * A cost known to be missing part of the whole: the sum of what is known, said as a floor, so it
   * is never read as everything the run or goal cost.
   */
  atLeast: (amount: string): string => `At least ${amount}`,
  /** {@link atLeast} in the middle of a sentence. */
  atLeastInSentence: (amount: string): string => `at least ${amount}`,
  /** A cost priced from a list, not charged by a provider, at least in part. */
  estimated: (cost: string): string => `${cost} (estimated)`,
  /** A cost known to be missing, with no part of it known. */
  unpriced: 'Price unknown',
  /** The tooltip of a cost that is only part of the whole. */
  partialNote: 'Not every cost is known, so this is the sum of those that are.',
  /**
   * The workspace's spend threshold on Settings › General (`runs.spendThresholdUsd`): a run that
   * costs more is flagged under Needs attention, and never stopped.
   */
  threshold: {
    label: 'Spend threshold per run',
    /** The word after the amount. */
    unit: 'US dollars',
  },
  /** The accessible name of a run's cost on a row. */
  rowLabel: (amount: string): string => `Cost ${amount}`,
} as const;

/** The words for what a run used, who it billed and where it ran (COR-3266). */
export const USAGE_COPY = {
  billingSource: 'Billing source',
  billing: {
    'api-key': 'Your API key',
    plan: 'Subscription plan',
    platform: 'Platform billing',
    // Usually a model on this computer, but any provider without a key records it: claim no more.
    none: 'No key needed',
    unknown: 'Unknown',
  },
  reportedLocation: 'Reported location',
  /** A run in this host's own process says no location: every run today is one. */
  location: { 'customer-managed': 'Customer-managed Worker', hosted: 'Hosted service' },
  /** The paired Worker a run used, by the name whoever paired it gave it (COR-3671). */
  worker: 'Worker',
  /** A token count the model did not state, where none was counted. */
  unknownTokens: 'Unknown',
  /** A token count that holds only the stated part. */
  atLeastTokens: (count: string): string => `At least ${count}`,
  /** {@link atLeastTokens} in the middle of a sentence. */
  atLeastTokensInSentence: (count: string): string => `at least ${count}`,
} as const;
