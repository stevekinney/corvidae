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

import type { RemoteTaskRecord } from '../../core/task-ledger/task-ledger.ts';
import type { ServerContext } from './context.ts';

/** One stretch of tracking a task: from its reservation or its long-poll hint to its release. */
export type TaskHold = {
  /** The run that enqueued the task; `undefined` for a task that names none. */
  readonly workflowExecutionToken?: string | undefined;
};

/** Note that this server now tracks `operationId` for the run with `workflowExecutionToken`. */
export function holdTask(
  context: ServerContext,
  operationId: string,
  workflowExecutionToken: string | undefined,
): TaskHold {
  const hold: TaskHold = { workflowExecutionToken };
  context.taskHolds.set(operationId, hold);
  return hold;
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
  if (!isTaskHeldBy(context, operationId, hold)) return;
  context.deadlineTracker.remove(operationId);
  context.deadlineTracker.add({ operationId, deadline });
}

/**
 * Let go of whatever this server still tracks under `record`'s ID for another run: its long-poll
 * hint, the slot of the Worker that holds it, and its deadline. The run is over and `record`
 * replaced its task, so nothing is left to finish; an answer the Worker still sends is refused by
 * its attempt token. `record` must have been read from the ledger just now, with no `await` since.
 */
export function releaseTaskOfAnotherRun(context: ServerContext, record: RemoteTaskRecord): void {
  const { operationId } = record;
  const hold = context.taskHolds.get(operationId);
  if (hold === undefined || hold.workflowExecutionToken === record.workflowExecutionToken) return;
  context.taskQueue.release(operationId);
  context.registry.completeTask(operationId);
  context.deadlineTracker.remove(operationId);
  forgetTaskHold(context, operationId);
}
