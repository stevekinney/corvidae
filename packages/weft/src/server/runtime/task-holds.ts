/**
 * Which run each task this server tracks belongs to (COR-3676).
 *
 * A run started again under the same ID mints the operation IDs its predecessor used, so an
 * operation ID alone does not say whose task the queue, the Worker's slot and the deadline heap are
 * tracking. The server notes the run beside the ID when it starts to track a task, and compares it
 * with the ledger record, which is the authority.
 *
 * A hold is compared by identity as well. Work that waits for storage takes the hold it began with
 * and, once it resumes, only touches this server's tracking while that hold is still the current one:
 * otherwise the ID has been given to another task meanwhile.
 *
 * @module server/runtime/task-holds
 */

import type { Storage } from '@lostgradient/storage';
import {
  decodeRemoteTaskRecord,
  taskLedgerKey,
  type RemoteTaskRecord,
} from '../../core/task-ledger/task-ledger.ts';
import type { PendingTask } from '../task-queue-types.ts';
import type { ServerContext } from './context.ts';

/** One stretch of tracking a task: from its reservation or its long-poll hint to its release. */
export type TaskHold = {
  /** The run that enqueued the task; `undefined` for a task that names none. */
  readonly workflowExecutionToken?: string | undefined;
  /** The claim that took the hold is under way, so its task may not be in the ledger yet. */
  claiming?: boolean;
  /** A read found another run's task during that claim, which must look again when it ends. */
  questioned?: boolean;
};

/**
 * Note that this server now tracks `operationId` for the run with `workflowExecutionToken`. The
 * run's task must have been read from the ledger, unless the hold is `claiming` it.
 */
export function holdTask(
  context: ServerContext,
  operationId: string,
  workflowExecutionToken: string | undefined,
  claiming = false,
): TaskHold {
  const hold: TaskHold = { workflowExecutionToken, claiming };
  context.taskHolds.set(operationId, hold);
  return hold;
}

/**
 * Put a long-poll hint in the queue with `place`, which says whether it could, and track its task.
 * Refused while a Worker has the ID: a dispatch can have reserved it since the caller last looked,
 * and a hint would take the hold its claim is waiting to go on with.
 */
export function holdLongPollHint(
  context: ServerContext,
  { operationId, workflowExecutionToken }: Pick<PendingTask, 'operationId'> & TaskHold,
  place: () => boolean,
): boolean {
  if (context.registry.isAssigned(operationId) || !place()) return false;
  holdTask(context, operationId, workflowExecutionToken);
  return true;
}

/** The hold on `operationId`, to be given to {@link isTaskHeldBy} after an `await`. */
export function currentTaskHold(context: ServerContext, operationId: string): TaskHold | undefined {
  return context.taskHolds.get(operationId);
}

/** Whether nothing else has taken `operationId` since `hold` was read. */
export function isTaskHeldBy(
  context: ServerContext,
  operationId: string,
  hold: TaskHold | undefined,
): boolean {
  return context.taskHolds.get(operationId) === hold;
}

/**
 * Whether what this server tracks under `operationId` is still the stored task's that was read with
 * `hold`, so that work on that task may change or end the tracking. A claim under way is not in the
 * ledger yet, so no stored task owns its slot: the claim itself ends its hold.
 */
export function isTrackingOf(
  context: ServerContext,
  operationId: string,
  hold: TaskHold | undefined,
): boolean {
  return isTaskHeldBy(context, operationId, hold) && hold?.claiming !== true;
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

/** Forget who holds `operationId`, where the caller ends the tracking itself. */
export function forgetTaskHold(context: ServerContext, operationId: string): void {
  context.taskHolds.delete(operationId);
}

/** Track `operationId` until `deadline` instead, unless another task has taken it since `hold`. */
export function moveTaskDeadline(
  context: ServerContext,
  operationId: string,
  hold: TaskHold | undefined,
  deadline: number,
): void {
  if (!isTrackingOf(context, operationId, hold)) return;
  context.deadlineTracker.remove(operationId);
  context.deadlineTracker.add({ operationId, deadline });
}

/**
 * A stored task and the hold it was checked against. Even the `await` of the read that returns them
 * gives way to other work, so whoever changes the task's tracking compares `hold` first.
 */
export type TaskUnderHold = {
  readonly record: RemoteTaskRecord | null;
  readonly hold: TaskHold | undefined;
};

/**
 * Read the task stored under `operationId`, and let go of whatever this server still tracks there
 * for a run it replaced: its long-poll hint, the slot of the Worker that holds it, and its deadline.
 * That run is over, so nothing is left to finish; an answer the Worker still sends is refused by its
 * attempt token.
 *
 * A record of another run only shows that the tracked task was replaced when that task was in the
 * ledger before the read began. Otherwise the record can be the older of the two:
 *
 * - the hold was taken, or its claim ended, during the read: the task is read again;
 * - the hold's claim is still under way: nothing is released and no record is returned.
 *   The claim is told, and once it ends it looks again itself ({@link TaskHold.questioned}).
 */
export async function readTaskReleasingAnotherRun(
  context: ServerContext,
  storage: Pick<Storage, 'get'>,
  operationId: string,
): Promise<TaskUnderHold> {
  for (;;) {
    const before = currentTaskHold(context, operationId);
    const wasInLedger = before?.claiming !== true;
    const record = decodeRemoteTaskRecord(await storage.get(taskLedgerKey(operationId)));
    const hold = currentTaskHold(context, operationId);
    if (record === null || hold === undefined) return { record, hold };
    if (hold.workflowExecutionToken === record.workflowExecutionToken) return { record, hold };
    if (hold.claiming === true) {
      hold.questioned = true;
      return { record: null, hold };
    }
    if (hold !== before || !wasInLedger) continue;
    context.taskQueue.release(operationId);
    context.registry.completeTask(operationId);
    context.deadlineTracker.remove(operationId);
    forgetTaskHold(context, operationId);
    return { record, hold: undefined };
  }
}
