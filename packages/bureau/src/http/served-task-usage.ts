/**
 * COR-3643 — a task's usage as one caller may read it. That a run billed someone's plan is a detail of
 * that plan, so a caller refused any model (`BureauHandlerOptions.hiddenModels`) reads `unknown` in its
 * place. Asked each time an answer or a frame is built, so a grant that ends mid-run ends here too.
 */
import type { Principal } from '@lostgradient/backchannel';

import type { HiddenModel } from '../agent-models.ts';
import {
  describedFailure,
  describedRunWorker,
  type RunWorkerDescription,
  type RunWorkerReaderHost,
} from '../run-worker.ts';
import type { TaskView } from '../task-registry.ts';
import type { TaskUsage } from '../task-usage.ts';

/**
 * What judges a caller: the handler's `readsPlanBilling`, or its `hiddenModels` when it has none. A
 * host that withholds more than a plan's models, as one with paired Workers does, says which.
 */
export type PlanReaderHost = {
  readonly hiddenModels: (principal: Principal) => Promise<HiddenModel | undefined>;
  readonly readsPlanBilling?: ((principal: Principal) => Promise<boolean>) | undefined;
};

/** Whether `principal` may be told that a run billed a plan. A check that fails tells nobody. */
export async function mayReadPlanBilling(
  host: PlanReaderHost,
  principal: Principal,
): Promise<boolean> {
  try {
    if (host.readsPlanBilling !== undefined) return await host.readsPlanBilling(principal);
    return (await host.hiddenModels(principal)) === undefined;
  } catch {
    return false;
  }
}

/** `usage` as a caller may read it; `readsPlan` is asked only when the usage names a plan. */
export async function servedTaskUsage(
  usage: TaskUsage,
  readsPlan: () => Promise<boolean>,
): Promise<TaskUsage> {
  if (usage.billing?.includes('plan') !== true || (await readsPlan())) return usage;
  const billing = usage.billing.map((source) => (source === 'plan' ? 'unknown' : source));
  return { ...usage, billing: [...new Set(billing)].toSorted() };
}

/** What judges how a caller reads a task: its plan, and the paired Worker its run uses (COR-3671). */
export type TaskReaderHost = PlanReaderHost & RunWorkerReaderHost;

/** Task views as `principal` may read them, ready for the wire. Their plan is judged once. */
export async function servedTaskViews(
  host: TaskReaderHost,
  principal: Principal,
  views: readonly TaskView[],
) {
  let judged: Promise<boolean> | undefined;
  const readsPlan = (): Promise<boolean> => (judged ??= mayReadPlanBilling(host, principal));
  return Promise.all(
    views.map(async (view) =>
      serve(view, readsPlan, await describedRunWorker(host, principal, view.id)),
    ),
  );
}

/** One task view as `principal` may read it, ready for the wire. */
export async function servedTaskView(host: TaskReaderHost, principal: Principal, view: TaskView) {
  const described = await describedRunWorker(host, principal, view.id);
  return serve(view, () => mayReadPlanBilling(host, principal), described);
}

async function serve(
  view: TaskView,
  readsPlan: () => Promise<boolean>,
  described: RunWorkerDescription,
) {
  const usage = view.usage === null ? null : await servedTaskUsage(view.usage, readsPlan);
  const { billing, ...rest } = usage ?? {};
  // The task was read before what it waits for, so one that is over by then waits for nothing.
  const waiting = view.status === 'working' ? described.waiting : undefined;
  return {
    ...view,
    statusMessage:
      view.status === 'failed'
        ? describedFailure(view.statusMessage, described)
        : view.statusMessage,
    ...(described.worker === undefined ? {} : { worker: { ...described.worker } }),
    ...(waiting === undefined ? {} : { waiting: { ...waiting } }),
    openWaits: [...view.openWaits],
    attention: [...view.attention],
    usage:
      usage === null
        ? null
        : { ...(rest as Omit<TaskUsage, 'billing'>), ...(billing && { billing: [...billing] }) },
  };
}
