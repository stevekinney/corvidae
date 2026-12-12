/**
 * When `runMaintenance()` next has work to do ({@link nextDueAt}), for a host that wakes the engine
 * from an alarm and so has no timer of its own to rely on.
 *
 * Every durable source comes from a record the engine already writes: a timer under one of the
 * scheduler's five time-ordered key prefixes (a sleep, a retry backoff, an execution deadline, a
 * condition deadline, a delayed start, a schedule's next tick, a terminal cleanup, a teardown), and
 * a retention deadline derived from the terminal index. Two things have no record and are answered
 * from memory instead: a parent polling a child it lost to a checkpoint race, and a run this engine
 * is still driving toward the first durable record of its next wait.
 *
 * @module core/engine/next-due-at
 */
import { pendingChildOutcomePollCount } from './child-outcome-poll.ts';
import type { EngineInternals } from './internals.ts';
import { hasPendingLaunches } from './local-execution.ts';
import { nextRetentionDeadline } from './retention-next-due.ts';

/**
 * Whether the run holds a registration that a durable record or an outside event ends: a sleep or
 * signal wait whose timer or signal is already written, a condition, update or review wait, or an
 * activity that deferred to an out-of-band completion. A run with none is still executing.
 */
function holdsWaitRegistration(internals: EngineInternals, workflowId: string): boolean {
  return (
    internals.sleepResolversByWorkflow.has(workflowId) ||
    internals.signalWaitersByWorkflow.has(workflowId) ||
    internals.parkedInlineWorkflows.has(workflowId) ||
    internals.conditionWaiters.has(workflowId) ||
    internals.updateWaitersByWorkflow.has(workflowId) ||
    internals.reviewWaitersByWorkflow.has(workflowId)
  );
}

/**
 * Whether this engine, running inline, is still driving a run toward its next durable wait: a
 * start queued or launching, a workflow body running between two operations, or an operation in
 * flight whose wait is not registered yet (an activity, or a sleep or signal wait whose timer or
 * record is not written). Work like this has written nothing a due time could be read from, so
 * the answer for it is "now": ask again once it has parked. A child-workflow operation is not
 * counted: the child is its own run, and counted for itself.
 */
function isDrivingRunsToTheirNextWait(internals: EngineInternals): boolean {
  if (hasPendingLaunches(internals)) return true;
  if (internals.inlineStrategy?.hasAdvanceInFlight() === true) return true;
  for (const [workflowId, record] of internals.inFlightOperations) {
    if (record.operation.type === 'child-workflow') continue;
    if (!holdsWaitRegistration(internals, workflowId)) return true;
  }
  return false;
}

/**
 * The earliest epoch-millisecond time at which `runMaintenance()` has durable work to do, or
 * `undefined` when it has none. A time already past means the work is due now.
 */
export async function nextDueAt(internals: EngineInternals): Promise<number | undefined> {
  const now = internals.options.getNow();
  const candidates: number[] = [];
  if (isDrivingRunsToTheirNextWait(internals)) candidates.push(now);
  if (pendingChildOutcomePollCount(internals) > 0) {
    candidates.push(now + internals.options.workflowClaimRenewIntervalMs);
  }
  const timerDueAt = await internals.scheduler.nextDueAt();
  if (timerDueAt !== undefined) candidates.push(timerDueAt);
  const retentionDueAt = await nextRetentionDeadline(internals);
  if (retentionDueAt !== undefined) candidates.push(retentionDueAt);
  return candidates.length === 0 ? undefined : Math.min(...candidates);
}
