/**
 * An accepted result whose Worker may never send it again (COR-3669). The ledger keeps it in the
 * `completing` record, so the server can end the task itself, once the attempt's lease is over.
 *
 * @module server/runtime/task-accepted-answer
 */
import type { RemoteTaskCompleting } from '../../core/task-ledger/task-ledger.ts';
import type { ServeOptions } from '../index.ts';
import type { ServerContext } from './context.ts';
import { endAttempt } from './task-holds.ts';
import { applyWorkerTaskResult } from './task-result-application.ts';

/** A `completing` record that holds the accepted result. */
export type AcceptedAnswer = RemoteTaskCompleting &
  Readonly<{ pendingAnswer: NonNullable<RemoteTaskCompleting['pendingAnswer']> }>;

/** Whether an accepted result is in its record. One that an older server accepted is not. */
export function holdsAnswer(record: RemoteTaskCompleting): record is AcceptedAnswer {
  return record.pendingAnswer !== undefined;
}

/**
 * End a task with the answer the ledger accepted, as its Worker would by sending it again. The
 * Worker had until the end of its lease to do that. It may be gone for good, or have lost its access
 * since, and the activity must not run a second time for an answer that is here.
 */
export async function applyAcceptedAnswer(
  context: ServerContext,
  options: ServeOptions,
  record: AcceptedAnswer,
): Promise<void> {
  const { operationId, attemptToken, pendingStatus, pendingAnswer, workerSessionId } = record;
  const applied = await applyWorkerTaskResult(
    options,
    context.metricsCollector ?? undefined,
    { operationId, attemptToken, status: pendingStatus, ...pendingAnswer },
    workerSessionId,
  );
  if (applied.ok) {
    endAttempt(context, record);
    return;
  }
  console.error(
    `[weft] Failed to apply the accepted answer of task "${operationId}": ${applied.reason}`,
  );
}
