/**
 * What a worker hears over its socket about a `taskResult`, and the record of how it was answered.
 *
 * Split out of `websocket-worker.ts` to keep that module under the
 * repository's per-file line ceiling.
 *
 * @module server/runtime/websocket-task-result-replies
 */

import type { Socket } from '@lostgradient/node-host';

import type { TaskResultMessage } from '../../worker/protocol.ts';
import type { ServeOptions } from '../index.ts';
import type { WebSocketData } from '../json-rpc-websocket-runtime.ts';
import type { TaskResultAuthorizationFailure } from './task-result-authorization.ts';
import {
  recordTaskResultDelivery,
  type TaskResultDeliveryAnswer,
} from './task-result-delivery-recorder.ts';
import { sendWorkerProtocolMessage } from './websocket-worker-messaging.ts';

/**
 * COR-230, acceptance criterion 13: a worker's `status: 'cancelled'`
 * `taskResult` is passed through as `'cancelled'`, distinctly from
 * `'failed'` — before COR-230 this folded into `'failed'` here, which is
 * exactly the generic-failure conflation criterion 13 exists to eliminate.
 * `commitTaskLedgerCompletion` decides from there whether the ledger has a
 * matching `Cancelling` record to resolve it against, or must normalize it
 * back to a failure itself (no cancellation was ever recorded).
 */
export function resolveTaskResultStatus(
  message: TaskResultMessage,
): 'completed' | 'failed' | 'cancelled' {
  if (message.status === 'completed') return 'completed';
  if (message.status === 'cancelled') return 'cancelled';
  return 'failed';
}

/**
 * The `protocolError` text for a rejected `taskResult`, shared by
 * `onTaskResultMessage`'s fast path and its fallback (COR-233) so both
 * report the same wording for the same failure. `'unknown-operation'` only
 * ever reaches this from the fallback (the fast path branches on
 * `inFlightTask === undefined` before authorizing) and gets its own,
 * machine-distinguishable wording (COR-237): unlike `'stale-attempt'` and
 * `'worker-mismatch'`, which both read as "someone else (or no one right
 * now) holds this attempt", `'unknown-operation'` means no ledger record has
 * ever existed for this `operationId` at all — a fundamentally different
 * fact for a caller inspecting the rejection to act on.
 */
export function taskResultRejectionMessage(
  reason: TaskResultAuthorizationFailure,
  operationId: string,
  workerId: string | undefined,
): string {
  if (reason === 'attempt-token-mismatch') {
    return `taskResult for operation "${operationId}" rejected — stale attempt token`;
  }
  if (reason === 'unknown-operation') {
    return `taskResult for operation "${operationId}" rejected — unknown operation`;
  }
  return `taskResult for operation "${operationId}" rejected — task not assigned to worker "${workerId ?? ''}"`;
}

/**
 * Record how a `taskResult` was answered in the operation's delivery history
 * (COR-1366). Called after the answer has been sent, so the worker's ack is
 * never delayed by the diagnostics write.
 */
export function recordWebSocketDelivery(
  options: ServeOptions,
  workerId: string | undefined,
  message: TaskResultMessage,
  answer: TaskResultDeliveryAnswer,
): Promise<void> {
  return recordTaskResultDelivery(
    options,
    {
      operationId: message.operationId,
      attemptToken: message.attemptToken,
      transport: 'webSocket',
      workerId,
      submittedStatus: resolveTaskResultStatus(message),
    },
    answer,
  );
}

/**
 * Hard-reject a `taskResult` with a correlated `protocolError` (protocol v7),
 * then record the rejection (COR-1366).
 */
export async function rejectTaskResult(
  options: ServeOptions,
  ws: Socket<WebSocketData>,
  workerId: string | undefined,
  message: TaskResultMessage,
  rejectionCode: Extract<TaskResultDeliveryAnswer, { outcome: 'rejected' }>['rejectionCode'],
  text: string,
): Promise<void> {
  sendWorkerProtocolMessage(ws, {
    type: 'protocolError',
    code: 'invalid_message',
    message: text,
    operationId: message.operationId,
    attemptToken: message.attemptToken,
  });
  await recordWebSocketDelivery(options, workerId, message, {
    outcome: 'rejected',
    rejectionCode,
    reason: text,
  });
}

/**
 * Acknowledge a worker's `taskResult` (COR-240, protocol v4). Sent only when
 * `commitTaskLedgerCompletion` produced an applied, duplicate, or
 * dead-lettered disposition — never for a hard rejection (unknown
 * operation, stale attempt, conflicting content, queued/newer attempt), which
 * the caller reports via a correlated `protocolError` instead (protocol v7,
 * see `commitAndAcknowledgeTaskResult`'s `else` branch).
 */
export function sendTaskResultAck(
  ws: Socket<WebSocketData>,
  operationId: string,
  attemptToken: string,
  disposition: 'applied' | 'duplicate' | 'dead-lettered',
): void {
  sendWorkerProtocolMessage(ws, { type: 'taskResultAck', operationId, attemptToken, disposition });
}
