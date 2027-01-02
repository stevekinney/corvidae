/**
 * The cancel that ends a task only while no worker has it (COR-3671), beside `cancelTask`, which also
 * asks a worker to stop.
 *
 * @module server/runtime/task-dispatch-conditional-cancel
 */

import { commitTaskLedgerTransition } from '../../core/task-ledger/task-ledger-runtime.ts';
import { recordCancellationIntent } from '../../core/task-ledger/task-ledger-transitions.ts';
import type { RemoteTaskRecord } from '../../core/task-ledger/task-ledger.ts';
import type { ServeOptions } from '../index.ts';
import type { ServerContext } from './context.ts';
import {
  buildTerminalResolutionWrites,
  tellParkedWorkflow,
} from './remote-activity-result-bridge.ts';
import { currentTaskHold, endTracking } from './task-holds.ts';

/** What `WeftServer.cancelQueuedTask` asks for. */
export type CancelQueuedTaskOptions = Readonly<{
  /**
   * `'never-taken'` ends the task only if no worker ever had it, and `'not-held'` also one that a
   * worker had and that is queued again. Each try of an activity's own `retry` is a new task, which
   * no worker had yet, whatever became of the try before it.
   */
  onlyIf: 'never-taken' | 'not-held';
  /** The cancellation reason, which is the message of the failure its workflow sees. */
  reason: string;
}>;

/**
 * What `WeftServer.cancelQueuedTask` did, or found.
 *
 * - `cancelled`: the task is ended and no worker can take it. Also when it was canceled already, for
 *   any reason and by anyone, and a worker may have had that one.
 * - `held`: a worker has it. Nothing changed.
 * - `taken-before`: it is queued and a worker had it before, and `onlyIf` was `'never-taken'`.
 *   Nothing changed.
 * - `ended`: it is over in another way, a dead letter included. Nothing changed.
 * - `not-found`: there is no such task.
 */
export type CancelQueuedTaskAnswer = 'cancelled' | 'held' | 'taken-before' | 'ended' | 'not-found';

/** What keeps the cancel from ending `record`, or `undefined` when nothing does. */
function answerWithoutWrite(
  record: RemoteTaskRecord,
  onlyIf: CancelQueuedTaskOptions['onlyIf'],
): CancelQueuedTaskAnswer | undefined {
  if (record.state === 'queued') {
    // A dead letter that an operator retries keeps its attempts and loses its `startedAt`.
    const taken = record.startedAt !== undefined || record.attempt > 1;
    return taken && onlyIf === 'never-taken' ? 'taken-before' : undefined;
  }
  if (record.state === 'deadLettered') return 'ended';
  if (record.state !== 'terminal') return 'held';
  return record.disposition === 'cancelled' ? 'cancelled' : 'ended';
}

/** How often the cancel is decided again after another write came first. */
const ATTEMPTS = 10;

/**
 * End `operationId` only while it is queued and meets `onlyIf`, and say which it was. Both are judged
 * on the record that the write replaces, so a worker's claim and this can't both win: a write that
 * loses reads the record again and answers from that. Rejects when the record can't be read, or keeps
 * changing, which decides nothing.
 */
export async function cancelQueuedTask(
  context: ServerContext,
  options: ServeOptions,
  operationId: string,
  { onlyIf, reason }: CancelQueuedTaskOptions,
): Promise<CancelQueuedTaskAnswer> {
  const cancellationToken = crypto.randomUUID();
  /** The task this was asked about. A run started again under the same ID has one of its own. */
  let asked: RemoteTaskRecord | undefined;
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const hold = currentTaskHold(context, operationId);
    const seen: { record?: RemoteTaskRecord; answer?: CancelQueuedTaskAnswer | undefined } = {};
    const result = await commitTaskLedgerTransition(
      options.engine.storage,
      operationId,
      (record, now) => {
        const isAsked =
          asked === undefined || record?.workflowExecutionToken === asked.workflowExecutionToken;
        if (record === null || !isAsked) {
          seen.answer = 'not-found';
          return { ok: false, reason: 'there is no such task' };
        }
        asked = record;
        seen.record = record;
        seen.answer = answerWithoutWrite(record, onlyIf);
        if (seen.answer !== undefined) return { ok: false, reason: `the task is ${record.state}` };
        return recordCancellationIntent(
          record,
          {
            expectedGeneration: record.generation,
            expectedAttempt: record.attempt,
            cancellationReason: reason,
            cancellationToken,
            cancellationGracePeriodMilliseconds: context.cancellationGracePeriodMs,
          },
          now,
        );
      },
      1,
      [],
      async (_record, nextRecord) => buildTerminalResolutionWrites(nextRecord),
    );
    if (result.ok || seen.answer === 'cancelled') {
      endTracking(context, operationId, hold);
      // Also when it was canceled already: an earlier call whose write landed and whose answer was
      // lost never told the workflow. One that isn't parked on this task is left alone.
      const ended = result.ok ? result.record : seen.record;
      if (ended?.state === 'terminal') await tellParkedWorkflow(options.engine, ended);
      return 'cancelled';
    }
    if (seen.answer !== undefined) return seen.answer;
  }
  throw new Error(`Whether operation "${operationId}" can be cancelled could not be decided.`);
}
