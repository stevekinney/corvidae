import type { TaskResult } from '../task-queue-types.ts';
import type { ServerContext } from './context.ts';
import { forgetTaskHold, isTaskHeldBy, type TaskHold } from './task-holds.ts';
import type { TaskResultDisposition } from './task-ledger-completion.ts';
import { recordTaskBacklogMetric } from './task-metrics.ts';

/**
 * Release what a long-poll claim holds once its attempt is over: the task
 * queue's tracking of the id and the registry's in-flight entry (the worker's
 * slot), as the WebSocket transport does for every result. A dead letter is not
 * a delivered result, so the queue is released without `complete()`, which
 * would signal a completion to whatever waits on the task.
 *
 * `hold` was read before the result was applied. The result can end its run,
 * and one started again since has the id for a task of its own.
 */
export function releaseLongPollAttempt(
  context: ServerContext,
  disposition: TaskResultDisposition,
  result: TaskResult,
  hold: TaskHold | undefined,
): void {
  if (!isTaskHeldBy(context, result.operationId, hold)) return;
  forgetTaskHold(context, result.operationId);
  // No further heartbeat/visibility extension will arrive, dead letter or not.
  context.deadlineTracker.remove(result.operationId);
  if (disposition === 'dead-lettered') {
    context.taskQueue.release(result.operationId);
  } else {
    context.taskQueue.complete(result);
  }
  context.registry?.completeTask(result.operationId);
  recordTaskBacklogMetric(context.metricsCollector, context.taskQueue);
}
