/**
 * COR-2524 and COR-3643 — what a task's run has used, what it cost, how that cost was worked out and
 * who it billed: the value kept on the task record and served on its view.
 *
 * Every write holds the whole run so far and replaces the last. Each accounting field is left out
 * when it is not known to hold, so an older record and a run with nothing to say read the same.
 */
import {
  BILLING_SOURCES,
  billingOfResult,
  type BillingSource,
  type RunAccounting,
} from '@lostgradient/operative';

/** Where a run ran: in the Bureau's own process, on a service, or in a customer's infrastructure. */
type TaskRuntime = 'local' | 'hosted' | 'customer-managed';

export const TASK_COST_BASES = ['reported', 'estimated', 'mixed'] as const;
export const TASK_RUNTIMES = ['local', 'hosted', 'customer-managed'] as const;

/**
 * COR-2524 — what a task's run has used and what it cost, as the record keeps it and the view
 * shows it. `costUsd` is `null`, never `0`, until a request has been priced from the model catalog:
 * a model with no price, or a run with nothing priced yet, is unknown, not free.
 */
export interface TaskUsage {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  readonly costUsd: number | null;
  /** How `costUsd` was worked out. Absent when no call was priced, and in an older record. */
  readonly costBasis?: 'reported' | 'estimated' | 'mixed' | undefined;
  /**
   * Some of the run's cost is known to be missing from `costUsd`: a call that could not be priced,
   * or a child agent's calls, which are never added to its parent. Never `false`.
   */
  readonly costIncomplete?: true | undefined;
  /**
   * Who the run's model calls and its child agents' bill, sorted and unique. Absent when the run
   * made no call, and in an older record.
   */
  readonly billing?: readonly BillingSource[] | undefined;
  /** A token count here was not stated by the model, so it holds a placeholder. Never `false`. */
  readonly tokensUnstated?: true | undefined;
  /** Absent when it is not stated, as for a run with no model call. */
  readonly runtime?: TaskRuntime | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isBillingList(value: unknown): value is readonly BillingSource[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (source, index) =>
        BILLING_SOURCES.some((known) => known === source) &&
        (index === 0 || value[index - 1] < source),
    )
  );
}

/** Whether a stored value is a usage this build can read, in every field. */
export function isTaskUsage(value: unknown): value is TaskUsage {
  if (!isRecord(value)) return false;
  const count = (field: unknown): boolean => typeof field === 'number' && Number.isFinite(field);
  const flag = (field: unknown): boolean => field === undefined || field === true;
  const oneOf = (field: unknown, known: readonly string[]): boolean =>
    field === undefined || known.some((entry) => entry === field);
  return (
    count(value['promptTokens']) &&
    count(value['completionTokens']) &&
    count(value['totalTokens']) &&
    (value['costUsd'] === null || count(value['costUsd'])) &&
    oneOf(value['costBasis'], TASK_COST_BASES) &&
    flag(value['costIncomplete']) &&
    (value['billing'] === undefined || isBillingList(value['billing'])) &&
    flag(value['tokensUnstated']) &&
    oneOf(value['runtime'], TASK_RUNTIMES)
  );
}

/** The fields of `usage` this build knows, each left out when it is absent, in a value of its own. */
export function taskUsageView(usage: TaskUsage): TaskUsage {
  const { costBasis, costIncomplete, billing, tokensUnstated, runtime } = usage;
  return {
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    totalTokens: usage.totalTokens,
    costUsd: usage.costUsd,
    ...(costBasis === undefined ? {} : { costBasis }),
    ...(costIncomplete === undefined ? {} : { costIncomplete }),
    ...(billing === undefined ? {} : { billing: [...billing] }),
    ...(tokensUnstated === undefined ? {} : { tokensUnstated }),
    ...(runtime === undefined ? {} : { runtime }),
  };
}

/**
 * `usage` with the `sources` a child billed, whose cost it never holds. A child that made no call
 * changes nothing. A usage that names no source is an older record's, which holds zeros for a call
 * that stated no usage, or that of a run that made no call: they read the same, so who else was
 * billed is not known.
 */
export function withChildSources(usage: TaskUsage, sources: readonly BillingSource[]): TaskUsage {
  if (sources.length === 0) return usage;
  const billing = [...new Set([...(usage.billing ?? ['unknown' as const]), ...sources])].toSorted();
  return { ...usage, costIncomplete: true, billing };
}

/** Whether two usages say the same in every field. */
export function sameTaskUsage(left: TaskUsage | undefined, right: TaskUsage): boolean {
  return (
    left !== undefined &&
    JSON.stringify(taskUsageView(left)) === JSON.stringify(taskUsageView(right))
  );
}

/**
 * `usage`, the first figure this process writes for a run whose record already holds one, with what
 * that record says a finished process learned and this one cannot: who the run's earlier child agents
 * and code agent turns billed, and that figures are missing.
 */
export function withInheritedAccounting(
  inherited: TaskUsage | undefined,
  usage: TaskUsage,
): TaskUsage {
  if (inherited === undefined) return usage;
  const billing = [...new Set([...(inherited.billing ?? []), ...(usage.billing ?? [])])].toSorted();
  const runtime = usage.runtime ?? inherited.runtime;
  return {
    ...usage,
    ...(inherited.costIncomplete === true ? { costIncomplete: true } : {}),
    ...(billing.length === 0 ? {} : { billing }),
    ...(inherited.tokensUnstated === true ? { tokensUnstated: true } : {}),
    ...(runtime === undefined ? {} : { runtime }),
  };
}

function fieldsOf(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

/** What a run in this process says of itself, from its events. */
export interface RunFigures {
  /** The run's `TokenUsage` so far. */
  readonly tokens: unknown;
  /** Its cost so far in US dollars. */
  readonly cost: unknown;
  /** Its `RunAccounting`. */
  readonly accounting: unknown;
  /** How many steps it took, for a hand-written agent that states no accounting. */
  readonly steps?: readonly unknown[] | undefined;
}

/**
 * A task's usage from a run's own figures and who its child agents bill, or `undefined` when the
 * tokens are not numbers. A cost that is not a finite number is `null`: unknown, never `0`. A child's
 * cost and tokens are never added, so a run with one has a cost known to be incomplete. A run that
 * made no call says nothing beyond its counts.
 */
export function taskUsageOf(
  figures: RunFigures,
  childBilling: readonly BillingSource[],
): TaskUsage | undefined {
  const { prompt, completion, total } = fieldsOf(figures.tokens);
  if (
    typeof prompt !== 'number' ||
    typeof completion !== 'number' ||
    typeof total !== 'number' ||
    !Number.isFinite(prompt + completion + total)
  ) {
    return undefined;
  }
  const { cost } = figures;
  const counts = {
    promptTokens: prompt,
    completionTokens: completion,
    totalTokens: total,
    costUsd: typeof cost === 'number' && Number.isFinite(cost) ? cost : null,
  };
  const own = ownAccounting(figures, counts);
  const billing = [...new Set([...(own.billing ?? []), ...childBilling])].toSorted();
  if (billing.length === 0 && Object.keys(own).length === 0) return counts;
  return taskUsageView({
    ...counts,
    ...own,
    ...(childBilling.length === 0 ? {} : { costIncomplete: true }),
    billing: billing.length === 0 ? undefined : billing,
    // Every run whose events reach this process is one it executes itself, so its model calls are
    // made here too, except where one says it was made on a customer's own computer (COR-3669).
    runtime: own.runtime ?? 'local',
  });
}

/**
 * The run's accounting. A hand-written agent can state none, or one that does not hold together:
 * when it shows work, who that billed and what it cost are unknown.
 */
function ownAccounting(figures: RunFigures, counts: TaskUsage): RunAccounting {
  const stated = fieldsOf(figures.accounting) as RunAccounting;
  if (Object.keys(stated).length > 0 && isTaskUsage({ ...counts, ...stated })) {
    const { costBasis, costIncomplete, billing, tokensUnstated, runtime } = stated;
    return {
      ...(runtime === undefined ? {} : { runtime }),
      ...(costBasis === undefined ? {} : { costBasis }),
      ...(costIncomplete === undefined ? {} : { costIncomplete }),
      ...(billing === undefined ? {} : { billing }),
      ...(tokensUnstated === undefined ? {} : { tokensUnstated }),
    };
  }
  const billing = billingOfResult({
    usage: {
      prompt: counts.promptTokens,
      completion: counts.completionTokens,
      total: counts.totalTokens,
    },
    steps: figures.steps,
  });
  return billing.length === 0 ? {} : { billing, costIncomplete: true };
}
