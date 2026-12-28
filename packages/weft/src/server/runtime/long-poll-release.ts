import type { TaskResult } from '../task-queue-types.ts';
import type { ServerContext } from './context.ts';
import { endAttempt } from './task-holds.ts';
import type { TaskResultDisposition } from './task-ledger-completion.ts';
import { recordTaskBacklogMetric } from './task-metrics.ts';

/**
 * Release what a long-poll claim holds once its attempt is over: the task
 * queue's tracking of the id and the registry's in-flight entry (the worker's
 * slot), as the WebSocket transport does for every result. A dead letter is not
 * a delivered result, so the queue is released without `complete()`, which
 * would signal a completion to whatever waits on the task.
 *
 * The result can end its run, and one started again since has the id for a task
 * of its own, which `attemptToken` tells apart.
 */
export function releaseLongPollAttempt(
  context: ServerContext,
  disposition: TaskResultDisposition,
  attemptToken: string,
  result: TaskResult,
): void {
  const attempt = { operationId: result.operationId, attemptToken };
  endAttempt(context, attempt, disposition === 'dead-lettered' ? undefined : result);
  recordTaskBacklogMetric(context.metricsCollector, context.taskQueue);
}
