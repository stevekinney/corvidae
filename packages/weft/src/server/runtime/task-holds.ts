/**
 * The one owner of what this server tracks for a task (COR-3676): its hint in the long-poll queue,
 * the slot of the Worker that has it, its deadline, and the hold that says whose they are. They begin
 * in {@link trackAttempt} or {@link trackHint} and end together in {@link endTracking}. Other code
 * takes hints off the queue and due deadlines off the tracker, but nothing else begins or ends them.
 * The one exception is a long-poll session that ends or expires: the registry drops it with its slots,
 * and its attempts stay watched here until their leases run out ({@link watchAttempt}).
 *
 * An operation ID does not say whose task it is, because a run started again under the same ID mints
 * the IDs its predecessor used. The hold names the run and the attempt, and the ledger record, which
 * is the authority, says whether that is still the task under the ID ({@link readTask}).
 *
 * @module server/runtime/task-holds
 */

import type { Storage } from '@lostgradient/storage';
import {
  decodeRemoteTaskRecord,
  taskLedgerKey,
  type RemoteTaskRecord,
} from '../../core/task-ledger/task-ledger.ts';
import type { DeadlineEntry } from '../deadline-tracker.ts';
import { onPendingTaskDropped } from '../task-queue-drops.ts';
import type { PendingTask, TaskResult } from '../task-queue-types.ts';
import type { ServerContext } from './context.ts';

/** What this server tracks an operation ID for. */
export type TaskHold = {
  /** The run that enqueued the task; `undefined` for a task that names none. */
  readonly workflowExecutionToken?: string | undefined;
  /** The attempt a Worker has, or that this server watches for another; none for a waiting task. */
  readonly attemptToken?: string;
  /** The attempt's claim is under way, so it may not be in the ledger yet. */
  readonly claiming?: boolean;
  /** A read found another task during that claim, which must look again when it ends. */
  questioned?: true;
};

/** One attempt at a task, as its ledger record names it. */
type Attempt = {
  readonly operationId: string;
  readonly workflowExecutionToken?: string | undefined;
  readonly attemptToken: string;
};

/** The Worker's slot that an attempt takes. */
type Slot = {
  readonly workerId: string;
  readonly visibilityTimeout: number;
  readonly fairShareKey?: string | undefined;
  readonly workflowRevision?: string | undefined;
};

export function currentTaskHold(context: ServerContext, operationId: string): TaskHold | undefined {
  return context.taskHolds.get(operationId);
}

/** Whether this server still tracks `attemptToken` under `operationId`. */
export function isAttemptHeld(
  context: ServerContext,
  { operationId, attemptToken }: Omit<Attempt, 'workflowExecutionToken'>,
): boolean {
  return currentTaskHold(context, operationId)?.attemptToken === attemptToken;
}

/** Track an attempt from here on, in the Worker's `slot` when this begins it, until `deadline`. */
export function trackAttempt(
  context: ServerContext,
  { operationId, workflowExecutionToken, attemptToken }: Attempt,
  { slot, deadline, claiming }: { slot?: Slot; deadline?: number; claiming?: boolean },
): TaskHold {
  if (slot !== undefined) {
    const { workerId, visibilityTimeout, fairShareKey, workflowRevision } = slot;
    context.registry.assignTask(
      workerId,
      operationId,
      visibilityTimeout,
      fairShareKey,
      attemptToken,
      workflowRevision,
    );
  }
  if (deadline !== undefined) context.deadlineTracker.add({ operationId, deadline });
  const hold = { workflowExecutionToken, attemptToken, ...(claiming && { claiming }) };
  context.taskHolds.set(operationId, hold);
  return hold;
}

/** Track a waiting task by the hint that `place` puts in the long-poll queue, and say if it did. */
export function trackHint(
  context: ServerContext,
  { operationId, workflowExecutionToken }: PendingTask,
  place: () => boolean,
): boolean {
  if (context.registry.isAssigned(operationId) || !place()) return false;
  context.taskHolds.set(operationId, { workflowExecutionToken });
  return true;
}

/**
 * End all that `hold` stands for, and say whether it was still the one in place. `result` is an
 * outcome to report to whoever put the task in the queue.
 */
export function endTracking(
  context: ServerContext,
  operationId: string,
  hold: TaskHold | undefined,
  result?: TaskResult,
): boolean {
  if (currentTaskHold(context, operationId) !== hold) return false;
  context.taskHolds.delete(operationId);
  context.registry?.completeTask(operationId);
  context.deadlineTracker.remove(operationId);
  if (result === undefined) context.taskQueue.release(operationId);
  else context.taskQueue.complete(result);
  return true;
}

/** {@link endTracking} for an attempt that is over, unless its ID is held for something else. */
export function endAttempt(
  context: ServerContext,
  { operationId, attemptToken }: Omit<Attempt, 'workflowExecutionToken'>,
  result?: TaskResult,
): boolean {
  const hold = currentTaskHold(context, operationId);
  if (hold !== undefined && hold.attemptToken !== attemptToken) return false;
  return endTracking(context, operationId, hold, result);
}

/**
 * Look at the ledger again at `deadline`, unless the ID is held for something else. An attempt this
 * server does not track, such as another server's, is watched from here on.
 */
export function watchAttempt(context: ServerContext, attempt: Attempt, deadline: number): void {
  const { operationId, attemptToken } = attempt;
  if (currentTaskHold(context, operationId) === undefined) {
    trackAttempt(context, attempt, { deadline });
  } else if (isAttemptHeld(context, { operationId, attemptToken })) {
    context.deadlineTracker.add({ operationId, deadline });
  }
}

/** Put back a deadline that a scan took and could not deal with, unless `hold` is over. */
export function retryDeadline(
  context: ServerContext,
  entry: DeadlineEntry,
  hold: TaskHold | undefined,
): void {
  if (currentTaskHold(context, entry.operationId) === hold) context.deadlineTracker.add(entry);
}

/** End the tracking of a hint that its queue drops because it waited too long. */
export function endTrackingOfDroppedHints(context: ServerContext): void {
  onPendingTaskDropped(context.taskQueue, (operationId) =>
    endTracking(context, operationId, currentTaskHold(context, operationId)),
  );
}

/** Whether `record` is the task that `hold` stands for, in the state it was held in. */
export function isTaskHeldBy(hold: TaskHold, record: RemoteTaskRecord | null): boolean {
  switch (record?.state) {
    case 'queued':
      return (
        hold.attemptToken === undefined &&
        hold.workflowExecutionToken === record.workflowExecutionToken
      );
    case 'leased':
    case 'completing':
    case 'cancelling':
      return hold.attemptToken === record.attemptToken;
    default:
      return false;
  }
}

/**
 * Whether a cancellation meant for `run` must leave `task` alone. A host can dispatch a task for a
 * workflow without naming its run; such a task has an ID of the host's own, and is canceled.
 */
export function isOfAnotherRun(task: TaskHold, run: TaskHold): boolean {
  return (
    task.workflowExecutionToken !== undefined &&
    task.workflowExecutionToken !== run.workflowExecutionToken
  );
}

/**
 * Read the task stored under `operationId`, and end the tracking of whatever it replaced there: the
 * task of an earlier run, or an attempt that another server gave back or settled. The hold that comes
 * back is the stored task's own, or `undefined` when nothing is tracked for it.
 *
 * The record can also be the older of the two. When the hold was taken during the read, the task is
 * read again. When its claim is still under way, only the claim can tell: nothing ends, no record is
 * returned, and the claim looks again once it is over ({@link TaskHold.questioned}).
 */
export async function readTask(
  context: ServerContext,
  storage: Pick<Storage, 'get'>,
  operationId: string,
): Promise<{ record: RemoteTaskRecord | null; hold: TaskHold | undefined }> {
  for (;;) {
    const before = currentTaskHold(context, operationId);
    const record = decodeRemoteTaskRecord(await storage.get(taskLedgerKey(operationId)));
    const hold = currentTaskHold(context, operationId);
    if (hold === undefined || isTaskHeldBy(hold, record)) return { record, hold };
    if (hold.claiming) {
      hold.questioned = true;
      return { record: null, hold };
    }
    if (hold !== before) continue;
    endTracking(context, operationId, hold);
    return { record, hold: undefined };
  }
}

/**
 * Go on with a claim that the ledger has accepted, and say whether its attempt is still held. It is
 * not when the lease ran out, the Worker left or a new run's task came before the claim heard back.
 */
export async function confirmClaim(
  context: ServerContext,
  storage: Pick<Storage, 'get'>,
  hold: TaskHold,
  attempt: Attempt & { readonly leaseDeadline: number },
): Promise<boolean> {
  const { operationId, leaseDeadline: deadline } = attempt;
  if (currentTaskHold(context, operationId) !== hold) {
    // The lease is in the ledger all the same, and may still have to run out.
    watchAttempt(context, attempt, deadline);
    return false;
  }
  trackAttempt(context, attempt, { deadline });
  if (hold.questioned) await readTask(context, storage, operationId);
  return isAttemptHeld(context, attempt);
}
