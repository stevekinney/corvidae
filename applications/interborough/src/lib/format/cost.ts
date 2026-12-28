/**
 * What a run used, cost and billed, in words (COR-2525, COR-3266). The Bureau reports a run's cost
 * in US dollars, and `null` when no request was priced: unknown, never free. It says besides how
 * that figure was worked out, whether part of it is known to be missing, and whether a token count
 * was not stated. Every surface takes its words from here, so one record reads one way.
 *
 * @module cost
 */
import { COST_COPY, USAGE_COPY } from '~/src/application/copy/cost.ts';
import type { TaskView } from '~/src/lib/bureau-tasks.ts';

type Usage = NonNullable<TaskView['usage']>;

/** One cent, in dollars: an amount below it is said as {@link COST_COPY.underOneCent}. */
const ONE_CENT = 0.01;

const DOLLARS = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * A run's cost as a person reads it: `< $0.01` under one cent, and otherwise dollars with two
 * decimals (`$0.12`, `$1,204.50`). `undefined` for a cost the run does not have (`null` or absent)
 * and for a figure that is not a finite amount of money, so the caller shows nothing.
 */
export function formatCost(costUsd: number | null | undefined): string | undefined {
  if (costUsd === null || costUsd === undefined || !Number.isFinite(costUsd) || costUsd < 0) {
    return undefined;
  }
  return costUsd < ONE_CENT ? COST_COPY.underOneCent : DOLLARS.format(costUsd);
}

/** What one record says of a cost: a task's usage, a reply's, or a goal attempt's. */
export type CostPart = {
  /** The amount in US dollars, or `null` or absent when the record has none. */
  readonly costUsd?: number | null | undefined;
  /** How exact the amount is: reported by the provider, estimated from a list price, or both. */
  readonly costBasis?: Usage['costBasis'] | undefined;
  /** `true` when some of what was spent is known to be missing from the amount. */
  readonly costIncomplete?: boolean | undefined;
  /** Who the calls billed, each source once. */
  readonly billing?: Usage['billing'] | undefined;
};

/** What one run, or several together, cost. */
export type AttemptsCost = {
  /** The sum of the parts that have a cost, in US dollars, or `null` when none has one. */
  readonly costUsd: number | null;
  /** `true` when some of the cost is known to be missing from the sum. */
  readonly partial: boolean;
  /** `true` when a priced part was estimated, at least in part. */
  readonly estimated?: true;
  /** `true` when every part billed nothing: a state of its own, never an amount of zero. */
  readonly nothingBilled?: true;
};

/**
 * Whether a record says nothing was billed: every call used no API key, and the record holds no
 * charge a provider reported. A zero is no charge, and an estimate from a list price is none. A
 * reader refused a source gets `unknown` beside `none`, which is not this.
 */
function billedNothing(usage: CostPart): boolean {
  if (usage.billing?.length !== 1 || usage.billing[0] !== 'none') return false;
  return !usage.costUsd || usage.costBasis === 'estimated';
}

/**
 * The cost of a goal, a chat or a workflow instance from its runs, or of one run from itself. A part
 * that billed nothing adds nothing and marks nothing; when every part did, the sum says so. Of the
 * others, a sum is partial when a part is incomplete or has no cost. With no priced part it is
 * unknown when a part is incomplete, and `null`, nothing to say, otherwise.
 */
export function attemptsCost(
  attempts: readonly { readonly usage: CostPart }[],
): AttemptsCost | null {
  const billed = attempts.filter(({ usage }) => !billedNothing(usage));
  if (billed.length === 0 && attempts.length > 0) {
    return { costUsd: 0, partial: false, nothingBilled: true };
  }
  let total = 0;
  let priced = 0;
  let incomplete = false;
  let estimated = false;
  for (const { usage } of billed) {
    incomplete ||= usage.costIncomplete === true;
    const cost = usage.costUsd;
    if (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0) continue;
    total += cost;
    priced += 1;
    estimated ||= usage.costBasis === 'estimated' || usage.costBasis === 'mixed';
  }
  if (priced === 0) return incomplete ? { costUsd: null, partial: true } : null;
  return {
    costUsd: total,
    partial: incomplete || priced < billed.length,
    ...(estimated ? { estimated } : {}),
  };
}

/** A sum as one part of a larger sum: what {@link attemptsCost} reads back from it. */
export function costPartOf(cost: AttemptsCost | null | undefined): CostPart {
  if (cost?.nothingBilled === true) return { costUsd: null, billing: ['none'] };
  return {
    costUsd: cost?.costUsd ?? null,
    costIncomplete: cost?.partial === true,
    costBasis: cost?.estimated === true ? 'estimated' : undefined,
  };
}

/**
 * A cost as every surface says it: `$0.12`, `$0.12 (estimated)`, `At least $0.12`, or `Price
 * unknown`. `sentence` is the form for the middle of a sentence. `undefined` when there is nothing
 * to say.
 */
export function formatAttemptsCost(
  cost: AttemptsCost | null,
  place: 'alone' | 'sentence' = 'alone',
): string | undefined {
  if (cost === null) return undefined;
  if (cost.costUsd === null) return COST_COPY.unpriced;
  const alone = place === 'alone';
  if (cost.nothingBilled === true) {
    return alone ? COST_COPY.nothingBilled : COST_COPY.nothingBilledInSentence;
  }
  const amount = formatCost(cost.costUsd);
  if (amount === undefined) return undefined;
  const floor = alone ? COST_COPY.atLeast : COST_COPY.atLeastInSentence;
  const underOneCent = alone
    ? COST_COPY.partialUnderOneCent
    : COST_COPY.partialUnderOneCentInSentence;
  const words = !cost.partial ? amount : cost.costUsd < ONE_CENT ? underOneCent : floor(amount);
  return cost.estimated === true ? COST_COPY.estimated(words) : words;
}

/** The cost text of one run's record. */
export function runCostText(usage: CostPart | null | undefined): string | undefined {
  return usage == null ? undefined : formatAttemptsCost(attemptsCost([{ usage }]));
}

/**
 * A token count as it is said. When a count was not stated, 0 is unknown and any other number is a
 * floor. `formatted` is the count as the surface writes numbers.
 */
export function tokenCountWords(
  count: number,
  unstated: boolean,
  formatted: string,
  place: 'alone' | 'sentence' = 'alone',
): string {
  if (!unstated) return formatted;
  if (count === 0) return USAGE_COPY.unknownTokens;
  return place === 'alone'
    ? USAGE_COPY.atLeastTokens(formatted)
    : USAGE_COPY.atLeastTokensInSentence(formatted);
}

/** Whether a value read off the wire names a billing source there are words for. */
function isBillingSource(value: unknown): value is keyof typeof USAGE_COPY.billing {
  return typeof value === 'string' && Object.hasOwn(USAGE_COPY.billing, value);
}

const COST_BASES = ['reported', 'estimated', 'mixed'] as const;
const RUNTIMES = ['local', 'hosted', 'customer-managed'] as const;

/**
 * The fields of a usage read off the wire, unchecked by any schema, that say how its cost was worked
 * out, who it billed, whether a count was not stated and where it ran. Each is left out unless it
 * holds a value there are words for.
 */
export function accountingOf(entry: Readonly<Record<string, unknown>>): {
  readonly costBasis?: (typeof COST_BASES)[number];
  readonly costIncomplete?: true;
  readonly billing?: (keyof typeof USAGE_COPY.billing)[];
  readonly tokensUnstated?: true;
  readonly runtime?: (typeof RUNTIMES)[number];
} {
  const basis = COST_BASES.find((known) => known === entry['costBasis']);
  const runtime = RUNTIMES.find((known) => known === entry['runtime']);
  const billing = entry['billing'];
  return {
    ...(basis === undefined ? {} : { costBasis: basis }),
    ...(entry['costIncomplete'] === true ? { costIncomplete: true } : {}),
    ...(Array.isArray(billing) ? { billing: billing.filter(isBillingSource) } : {}),
    ...(entry['tokensUnstated'] === true ? { tokensUnstated: true } : {}),
    ...(runtime === undefined ? {} : { runtime }),
  };
}

/** One word for each source a run billed; none when it is not recorded, or recorded as unknown only. */
export function billingSourceWords(billing: Usage['billing'] | undefined): string[] {
  if (billing === undefined || billing.every((source) => source === 'unknown')) return [];
  // In the order the words are listed: who was billed first, then no key, then unknown.
  return Object.entries(USAGE_COPY.billing)
    .filter(([source]) => (billing as readonly string[]).includes(source))
    .map(([, words]) => words);
}

/** Where a run was reported to run, when that is somewhere other than this host. */
export function reportedLocation(runtime: Usage['runtime'] | undefined): string | undefined {
  return runtime === 'customer-managed' || runtime === 'hosted'
    ? USAGE_COPY.location[runtime]
    : undefined;
}
