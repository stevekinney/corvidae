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
  /** A call was made on a customer's own computer; see `TokenUsage.runtime`. */
  runtime?: TokenUsage['runtime'];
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
 * `usage` with no `billing`, nor the `runtime` that goes with it, for anything a caller or a model
 * reads. The same object when it has neither.
 */
export function withoutBilling(usage: TokenUsage): TokenUsage {
  if (usage.billing === undefined && usage.runtime === undefined) return usage;
  const { billing: _billing, runtime: _runtime, ...rest } = usage;
  return rest;
}

/**
 * COR-3643 — told who the calls of each child run bill, by the child's dispatcher, in the same turn
 * the child's result is handed back. A parent's own accounting never counts a child's calls, so
 * this is how the host that records the parent learns of them. In-process only: it is on no event.
 */
export interface ChildBillingObserver {
  /** A child was dispatched and has not finished. */
  started(parentRunId: string, childRunId: string): void;
  /** A child finished; `billing` is empty when it made no call. */
  settled(parentRunId: string, childRunId: string, billing: readonly BillingSource[]): void;
}

/** Who the children of one run bill, a child still running counting as `unknown`. */
export interface ChildBilling extends ChildBillingObserver {
  /** Sorted and unique; empty when no child has made a call. */
  billing(): BillingSource[];
}

/** Keeps the {@link ChildBilling} of one run, whatever parent identifier its children report. */
export function createChildBilling(): ChildBilling {
  const children = new Map<string, readonly BillingSource[]>();
  return {
    started: (_parentRunId, childRunId) => void children.set(childRunId, ['unknown']),
    settled: (_parentRunId, childRunId, billing) => void children.set(childRunId, [...billing]),
    billing: () => [...new Set([...children.values()].flat())].toSorted(),
  };
}

/**
 * Who a finished run billed, read from its result. A result that states no accounting but shows
 * work (a hand-written agent's, which may leave fields out) billed someone unknown.
 */
export function billingOfResult(result: {
  readonly accounting?: RunAccounting | undefined;
  readonly usage?: TokenUsage | undefined;
  readonly steps?: readonly unknown[] | undefined;
}): BillingSource[] {
  return restoredBilling({
    billing: result.accounting?.billing,
    step: result.steps?.length ?? 0,
    totalUsage: result.usage ?? { prompt: 0, completion: 0, total: 0 },
  });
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
    ...(run.runtime === undefined ? {} : { runtime: run.runtime }),
    ...(tokensUnstated ? { tokensUnstated: true as const } : {}),
  };
  return Object.keys(accounting).length === 0 ? undefined : accounting;
}
