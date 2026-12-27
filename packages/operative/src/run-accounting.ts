/**
 * COR-3642 — what a run records about each of its model calls, and the {@link RunAccounting} read
 * from it. Everything here is derived from checkpointed state, so a resumed run answers as an
 * uninterrupted one does.
 */
import {
  type AccumulatedCost,
  accumulateUnpricedRequest,
  reportedAccumulatedCost,
  seedAccumulatedCost,
} from './cost-estimation';
import type { RunAccounting, RunOptions, TokenUsage } from './types';

/** Who a model call bills. */
export type BillingSource = NonNullable<TokenUsage['billing']>;

/** The run state accounting is read from; `RunState` satisfies it. */
export interface CallRecord {
  totalUsage: TokenUsage;
  cost?: AccumulatedCost | undefined;
  /** Who the run's calls bill, sorted and unique; empty before the first call. */
  billing?: BillingSource[] | undefined;
  /** A call answered with no usage, so what it cost and how many tokens it used are unknown. */
  callWithoutUsage?: true | undefined;
}

/** Every value of `TokenUsage.billing`. */
export const BILLING_SOURCES = ['api-key', 'plan', 'platform', 'none', 'unknown'] as const;

/**
 * `billing` with `source` added, sorted and unique. A source that is absent, or is not one of
 * {@link BILLING_SOURCES} (usage comes from a caller's `generate` or a thrown error), adds
 * `unknown`.
 */
export function addBilling(
  billing: readonly BillingSource[] | undefined,
  source: unknown,
): BillingSource[] {
  const stated = BILLING_SOURCES.find((value) => value === source) ?? 'unknown';
  return [...new Set([...(billing ?? []), stated])].toSorted();
}

/**
 * The billing of a checkpoint. One saved before billing was recorded has none: if it had taken a
 * step, or totalled any usage (an aborted step does without advancing), who was billed is unknown.
 */
export function restoredBilling(cursor: {
  billing?: readonly BillingSource[] | undefined;
  step: number;
  totalUsage: TokenUsage;
}): BillingSource[] {
  if (cursor.billing !== undefined) return [...cursor.billing];
  const { prompt, completion } = cursor.totalUsage;
  return cursor.step > 0 || prompt > 0 || completion > 0 ? ['unknown'] : [];
}

/**
 * The cost accumulator for usage that was totalled without one (a checkpoint from before costs
 * were accumulated): priced at the run's model, or marked unpriced when that model has no price,
 * so a later priced request cannot pass for the whole run.
 */
export function priorCost(
  usage: TokenUsage,
  costEstimation: RunOptions['costEstimation'],
): AccumulatedCost | undefined {
  if (!costEstimation) return undefined;
  const seeded = seedAccumulatedCost(usage, costEstimation.model, costEstimation.pricing);
  if (seeded !== undefined) {
    // A total holding a placeholder zero for a count nothing stated is priced short.
    return usage.unstated?.some((count) => count !== 'total') === true
      ? accumulateUnpricedRequest(seeded)
      : seeded;
  }
  return usage.prompt > 0 || usage.completion > 0
    ? accumulateUnpricedRequest(undefined)
    : undefined;
}

/** How the run's cost was worked out, or `undefined` for a run with no model call to describe. */
export function runAccounting(
  run: CallRecord,
  costEstimation?: RunOptions['costEstimation'],
): RunAccounting | undefined {
  const cost = run.cost ?? priorCost(run.totalUsage, costEstimation);
  const known = reportedAccumulatedCost(cost);
  const reported = known?.reportedCost !== undefined;
  // A checkpoint from before `estimated` was kept says so only by a sum above zero.
  const estimated =
    known !== undefined &&
    (known.estimated === true ||
      known.promptCost + known.completionCost + known.cacheWriteCost + known.cacheReadCost > 0);
  const billing = run.billing ?? [];
  const incomplete =
    cost?.unpriced === true ||
    run.callWithoutUsage === true ||
    (billing.length > 0 && known === undefined);
  const tokensUnstated =
    run.callWithoutUsage === true || (run.totalUsage.unstated?.length ?? 0) > 0;
  const accounting: RunAccounting = {
    ...(estimated && reported
      ? { costBasis: 'mixed' as const }
      : estimated
        ? { costBasis: 'estimated' as const }
        : reported
          ? { costBasis: 'reported' as const }
          : {}),
    ...(incomplete ? { costIncomplete: true as const } : {}),
    ...(billing.length > 0 ? { billing: [...billing] } : {}),
    ...(tokensUnstated ? { tokensUnstated: true as const } : {}),
  };
  return Object.keys(accounting).length === 0 ? undefined : accounting;
}
