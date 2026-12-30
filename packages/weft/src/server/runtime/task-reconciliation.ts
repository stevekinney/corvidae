import { storageKeys } from '@lostgradient/storage';
import { ActivityFailedEvent } from '../../core/events.ts';
import { tagWorkflowEventGeneration } from '../../core/events/workflow-event-generation.ts';
import {
  buildAttemptDispositionWriteForToken,
  buildCurrentAttemptDispositionWrites,
} from '../../core/task-ledger/task-attempt-runtime.ts';
import { taskAttemptPrefix } from '../../core/task-ledger/task-attempt.ts';
import {
  commitTaskLedgerDelete,
  commitTaskLedgerTransition,
} from '../../core/task-ledger/task-ledger-runtime.ts';
import {
  canDeleteRetainedTerminalTask,
  commitUncertainCancellation,
  requeueExpiredAttempt,
} from '../../core/task-ledger/task-ledger-transitions.ts';
import {
  decodeRemoteTaskRecord,
  type RemoteTaskCancelling,
  type RemoteTaskLeased,
  type RemoteTaskQueued,
  type RemoteTaskRecord,
  type RemoteTaskTerminal,
} from '../../core/task-ledger/task-ledger.ts';
import { taskResultDeliveryKey } from '../../core/task-ledger/task-result-delivery.ts';
import type { ServeOptions } from '../index.ts';
import type { ServerContext } from './context.ts';
import { drainLongPollQueueInBackground } from './long-poll-drain.ts';
import {
  buildTerminalResolutionWrites,
  tellParkedWorkflow,
} from './remote-activity-result-bridge.ts';
import { applyAcceptedAnswer, holdsAnswer, type AcceptedAnswer } from './task-accepted-answer.ts';
import { taskDispatchFromLedgerRecord } from './task-dispatch-envelope.ts';
import { scheduleDelayedDispatch } from './task-dispatch.ts';
import {
  currentTaskHold,
  endAttempt,
  isTaskHeldBy,
  readTask,
  retryDeadline,
  watchAttempt,
} from './task-holds.ts';
import {
  isTaskHeartbeatStaleForMetrics,
  recordTaskRequeueMetric,
  recordTaskRetryMetric,
  recordTaskStaleHeartbeatMetric,
  recordWorkerCapacitySaturationMetric,
} from './task-metrics.ts';

interface ManualTaskReconciliationRegistration {
  scanAt?: (operationId: string, trackedDeadline: number, now: number) => Promise<void>;
}

interface ManualTaskReconciliationForTesting {
  readonly options: ServeOptions;
  scanAt(operationId: string, trackedDeadline: number, now: number): Promise<void>;
}

const manualTaskReconciliationRegistrations = new WeakMap<
  ServeOptions,
  ManualTaskReconciliationRegistration
>();

/** @internal Restricts manual reconciliation to explicitly marked test options. */
export function useManualTaskReconciliationForTesting(
  options: ServeOptions,
): ManualTaskReconciliationForTesting {
  const registration: ManualTaskReconciliationRegistration = {};
  manualTaskReconciliationRegistrations.set(options, registration);
  return {
    options,
    scanAt(operationId, trackedDeadline, now) {
      if (registration.scanAt === undefined) {
        throw new Error('Manual task reconciliation requires a running test server');
      }
      return registration.scanAt(operationId, trackedDeadline, now);
    },
  };
}

/** @internal Installs the narrow one-shot test controller before a server starts. */
export function consumeManualTaskReconciliationForTesting(
  options: ServeOptions,
  context: ServerContext,
  cleanupWorkflowIndex: (operationId: string) => void,
): boolean {
  const registration = manualTaskReconciliationRegistrations.get(options);
  manualTaskReconciliationRegistrations.delete(options);
  if (registration === undefined) return false;

  registration.scanAt = async (operationId, trackedDeadline, now) => {
    context.deadlineTracker.add({ operationId, deadline: trackedDeadline });
    await scanExpiredTasks(context, options, cleanupWorkflowIndex, now);
  };
  return true;
}

/**
 * Given a leased ledger record whose visibility deadline has passed, either
 * permanently fail the task (retry attempts exhausted) or requeue it with
 * backoff for redispatch. Both the worker-disconnect handler and the
 * visibility-timeout scanner share this logic. A single attempt, no retry —
 * a lost compare-and-swap here means a concurrent heartbeat renewed the
 * lease or another actor already resolved this attempt, and retrying the
 * identical transition cannot change that outcome.
 */
export async function reassignOrExpireTask(
  context: ServerContext,
  options: ServeOptions,
  operationId: string,
  record: RemoteTaskLeased,
  reason: string = 'visibility-timeout',
): Promise<void> {
  // Worker disconnect forfeits the lease immediately rather than waiting for
  // the deadline to pass — see `RequeueExpiredAttemptInput.skipDeadlineCheck`.
  const skipDeadlineCheck = reason === 'worker-disconnect';
  const result = await commitTaskLedgerTransition(
    options.engine.storage,
    operationId,
    (current, now) =>
      requeueExpiredAttempt(
        current,
        { attemptToken: record.attemptToken, requeueReason: reason, skipDeadlineCheck },
        now,
      ),
    1,
    [],
    // Acceptance criterion 5: the retiring attempt's identity and
    // disposition are retained on requeue, not overwritten — a fresh
    // `TaskAttemptRecord` for the NEXT attempt is written separately, at its
    // own claim. This covers requeue from every origin `reassignOrExpireTask`
    // is called from: visibility-timeout expiry (`scanExpiredTasks`), worker
    // disconnect (`worker-disconnect-requeue.ts`), and startup recovery of an
    // already-expired lease (`task-ledger-recovery.ts`) — acceptance
    // criteria 5, 6 (disconnect/restart attributability), and the "restart"
    // and "disconnect" fixtures all resolve through this one call site.
    async (_current, nextRecord, now) => [
      ...(await buildAttemptDispositionWriteForToken(
        options.engine.storage,
        operationId,
        record.attemptToken,
        {
          disposition: nextRecord.state === 'terminal' ? 'retryExhausted' : 'requeued',
          dispositionAt: now,
          dispositionReason: reason,
        },
      )),
      // Acceptance criterion 6: retry exhaustion co-commits the durable
      // async-activity resolution record too, so a parked `ctx.run()` can
      // resume with the real exhaustion error even across a crash — same
      // reasoning as the ordinary completion path
      // (`task-ledger-completion.ts`'s `commitTerminalFromCompleting`).
      ...buildTerminalResolutionWrites(nextRecord),
    ],
  );
  if (!result.ok) {
    console.error(`[weft] Failed to requeue/expire task "${operationId}": ${result.reason}`);
    return;
  }
  // A long-poll claim stays tracked until its attempt ends, and a tracked id is refused a second
  // dispatch. Released only once the ledger has retired the attempt: a write that fails leaves
  // it claimed, and a crash after the write rebuilds the queue from the ledger on restart.
  endAttempt(context, record);
  recordWorkerCapacitySaturationMetric(context.metricsCollector, context.registry);

  if (result.record.state === 'terminal') {
    options.engine.dispatchEvent(
      tagWorkflowEventGeneration(
        new ActivityFailedEvent(
          operationId,
          record.workflowId ?? '',
          record.activityName,
          new Error(result.record.error),
          record.attempt,
        ),
        record.workflowExecutionToken,
      ),
    );
    await tellParkedWorkflow(options.engine, result.record);
    return;
  }

  recordTaskRetryMetric(context.metricsCollector);
  recordTaskRequeueMetric(context.metricsCollector);

  const delay = Math.max(0, result.record.availableAt - Date.now());
  scheduleDelayedDispatch(context, options, taskDispatchFromLedgerRecord(record), delay);
}

/**
 * Redispatch a `queued` ledger record whose delayed-retry `availableAt` has
 * elapsed. Covers the case where the process-local `setTimeout` a durable
 * retry's original `scheduleDelayedDispatch` call armed was lost — to a
 * restart, or because the record was never dispatched from this process at
 * all (e.g. written by a peer) — so `availableAt` is the correctness
 * mechanism and the timer is only a latency optimization. Skipped when the
 * operation is already tracked in-memory (dispatched or mid-redispatch) so
 * this never races a live attempt.
 */
function redispatchAvailableQueuedRecord(
  context: ServerContext,
  options: ServeOptions,
  decoded: RemoteTaskQueued,
): void {
  if (context.registry.isAssigned(decoded.operationId)) return;
  if (context.taskQueue.isTracked(decoded.operationId)) return;
  scheduleDelayedDispatch(context, options, taskDispatchFromLedgerRecord(decoded), 0);
}

/**
 * Reap an adopted terminal record once it has aged past
 * {@link ServeOptions.taskRetentionWindowMs} (WFT-24). No-ops when the
 * option is unset — retention is opt-in, `undefined` means "keep terminal
 * records forever," matching the acceptance criterion's letter ("terminal
 * results remain until workflow adoption or explicit retained-dead-letter
 * disposition") rather than a default that starts silently deleting data on
 * upgrade. Unadopted terminal records are never reaped here regardless of
 * age — `canDeleteRetainedTerminalTask`'s own precondition already rejects
 * them, but the age check short-circuits first to avoid a wasted read on
 * every young record.
 */
async function reapRetainedTerminalRecord(
  options: ServeOptions,
  decoded: RemoteTaskTerminal,
  now: number,
): Promise<void> {
  if (options.taskRetentionWindowMs === undefined) return;
  if (!decoded.adopted) return;
  const retainedSince = decoded.adoptedAt ?? decoded.terminalAt;
  if (now - retainedSince < options.taskRetentionWindowMs) return;

  // Acceptance criterion 12: purge removes attempt records through bounded
  // operations. The number of attempts under one operationId is bounded by
  // its retry policy, so this prefix scan — and the single conditionalBatch
  // it feeds — never approaches a full-ledger scan.
  const attemptKeys: string[] = [];
  for await (const attemptKey of storageKeys(
    options.engine.storage,
    taskAttemptPrefix(decoded.operationId),
  )) {
    attemptKeys.push(attemptKey);
  }

  const deleted = await commitTaskLedgerDelete(
    options.engine.storage,
    decoded.operationId,
    (current) =>
      canDeleteRetainedTerminalTask(current, {
        expectedRetentionGeneration: decoded.retentionGeneration,
      }),
    1,
    // COR-1366: the operation's delivery history is purged with it.
    [...attemptKeys, taskResultDeliveryKey(decoded.operationId)],
  );
  if (!deleted.ok) {
    console.error(
      `[weft] Failed to reap retained terminal task "${decoded.operationId}": ${deleted.reason}`,
    );
  }
}

/** An attempt this server ends itself once its deadline has passed. */
type AttemptWithDeadline = RemoteTaskLeased | RemoteTaskCancelling | AcceptedAnswer;

function hasDeadline(record: RemoteTaskRecord | null): record is AttemptWithDeadline {
  if (record?.state === 'completing') return holdsAnswer(record);
  return record?.state === 'leased' || record?.state === 'cancelling';
}

/**
 * End an attempt whose deadline has passed, or look at it again when it does. An expired lease is
 * requeued or exhausted ({@link reassignOrExpireTask}). A cancellation that got no cooperative
 * `taskResult(status: 'cancelled')` in time (COR-230, acceptance criterion 15) is force-settled with
 * `uncertain: true`, because the server does not know whether the activity actually stopped. An
 * accepted answer is applied ({@link applyAcceptedAnswer}).
 */
async function endOverdueAttempt(
  context: ServerContext,
  options: ServeOptions,
  record: AttemptWithDeadline,
  now: number,
  cleanupWorkflowIndex: (operationId: string) => void,
): Promise<void> {
  const deadline =
    record.state === 'cancelling' ? record.cancellationDeadline : record.leaseDeadline;
  // Also puts back the deadline of an attempt that a write below fails to end.
  watchAttempt(context, record, deadline);
  if (deadline > now) return;

  if (record.state === 'leased') {
    await reassignOrExpireTask(context, options, record.operationId, record);
  } else if (record.state === 'completing') {
    await applyAcceptedAnswer(context, options, record);
  } else {
    await settleUncertainCancellation(context, options, record);
  }
  // A task that has the ID by now has its own entry in the index.
  if (currentTaskHold(context, record.operationId) === undefined) {
    cleanupWorkflowIndex(record.operationId);
  }
}

async function settleUncertainCancellation(
  context: ServerContext,
  options: ServeOptions,
  { operationId, attemptToken }: RemoteTaskCancelling,
): Promise<void> {
  const { storage } = options.engine;
  const settled = await commitTaskLedgerTransition(
    storage,
    operationId,
    (current, now) => commitUncertainCancellation(current, { attemptToken }, now),
    1,
    [],
    async (current, nextRecord, now) => [
      ...(await buildCurrentAttemptDispositionWrites(storage, current, {
        disposition: 'cancelled',
        dispositionAt: now,
        dispositionReason: 'cancellation deadline elapsed with no cooperative result',
      })),
      // Acceptance criterion 6: same reasoning as the cooperative cancellation path in
      // `task-ledger-completion.ts`.
      ...buildTerminalResolutionWrites(nextRecord),
    ],
  );
  // Refused when the Worker's own result got there first. The deadline shows it on the next pass.
  if (!settled.ok) return;
  endAttempt(context, { operationId, attemptToken });
  await tellParkedWorkflow(options.engine, settled.record);
}

/**
 * Drain expired entries from the in-memory deadline heap and reassign
 * their tasks. Only touches storage for the specific operations whose
 * deadlines have actually passed — no full ledger scan.
 */
export async function scanExpiredTasks(
  context: ServerContext,
  options: ServeOptions,
  cleanupWorkflowIndex: (operationId: string) => void,
  now = Date.now(),
): Promise<void> {
  if (context.scanRunning) return;
  context.scanRunning = true;
  try {
    const expired = context.deadlineTracker.drainExpired(now);

    for (const entry of expired) {
      const { operationId } = entry;
      const hold = currentTaskHold(context, operationId);
      // Skip if the reconciliation scanner (or a previous iteration) is
      // already acting on this operation — re-queue the heap entry so the
      // fast path will revisit it on the next tick once the other worker
      // has released the claim.
      if (context.processingOperations.has(operationId)) {
        retryDeadline(context, entry, hold);
        continue;
      }
      context.processingOperations.add(operationId);
      try {
        // When the deadline was for a task another run has replaced since, this frees its slot.
        const { record } = await readTask(context, options.engine.storage, operationId);
        // Anything else was already resolved or requeued by another path. The deadline can also have
        // moved since the entry was added to the heap, with a heartbeat or a cancellation.
        if (hasDeadline(record)) {
          await endOverdueAttempt(context, options, record, now, cleanupWorkflowIndex);
        }
      } catch (error) {
        // Re-add to the heap so it will be retried on the next tick
        // instead of waiting for the slower reconciliation scan.
        retryDeadline(context, entry, hold);
        console.error(
          `[weft] Failed to process expired task "${operationId}" — will retry:`,
          error,
        );
      } finally {
        context.processingOperations.delete(operationId);
      }
    }
  } catch (error) {
    console.error('[weft] Visibility timeout scanner error:', error);
  } finally {
    context.scanRunning = false;
  }
}

/**
 * The task a sweep goes on with. When this server tracks something else under the ID, either that is
 * over or the scan's bytes are older than it: a second read tells which, and ends it in the first case.
 */
async function readTrackedTask(
  context: ServerContext,
  options: ServeOptions,
  scanned: RemoteTaskRecord | null,
): Promise<RemoteTaskRecord | null> {
  if (scanned === null) return null;
  const hold = currentTaskHold(context, scanned.operationId);
  if (hold === undefined || isTaskHeldBy(hold, scanned)) return scanned;
  const { record } = await readTask(context, options.engine.storage, scanned.operationId);
  return record;
}

/**
 * Periodic full-ledger safety net (WFT-23), independent of the in-memory
 * deadline heap `scanExpiredTasks` drains: catches `leased` records whose
 * expiry was never tracked in the heap (written by a peer, or lost to a
 * restart), `queued` records whose durable `availableAt` has elapsed but
 * whose `scheduleDelayedDispatch` timer never fired (same causes), and
 * (WFT-24) adopted `terminal` records old enough to reap under
 * {@link ServeOptions.taskRetentionWindowMs}, and (COR-230, acceptance
 * criterion 15) `cancelling` records whose cancellation-deadline heap entry
 * was never tracked or was lost — same causes as the `leased` case, same
 * "ensure it's tracked, or force-settle it if already due" treatment.
 * A `completing` record that holds its answer is applied once its lease is
 * over ({@link applyAcceptedAnswer}); one that holds only a digest waits for
 * its Worker to send the answer again. `deadLettered` is left untouched.
 */
export async function reconcileOrphanedRecords(
  context: ServerContext,
  options: ServeOptions,
  cleanupWorkflowIndex: (operationId: string) => void,
): Promise<void> {
  if (context.reconciliationRunning) return;
  context.reconciliationRunning = true;
  try {
    const now = Date.now();
    let staleHeartbeatCount = 0;
    for await (const [, value] of options.engine.storage.scan('task-ledger:')) {
      // `server.stop()` may run while this scan is still in flight — see
      // the identical guard and comment in `task-ledger-recovery.ts`'s
      // startup scan, which this mirrors for the same reason: stop
      // processing further records once shutdown has begun, so this loop
      // cannot issue a durable write or delete against a torn-down server.
      if (context.stopping) return;
      try {
        const decoded = await readTrackedTask(context, options, decodeRemoteTaskRecord(value));
        if (decoded === null) continue;
        if (decoded.state === 'queued') {
          if (decoded.availableAt <= now)
            redispatchAvailableQueuedRecord(context, options, decoded);
          continue;
        }
        if (decoded.state === 'terminal') {
          await reapRetainedTerminalRecord(options, decoded, now);
          continue;
        }
        // An attempt whose deadline was never tracked (written by a peer) or was lost (a restart).
        if (!hasDeadline(decoded)) continue;
        if (decoded.state === 'leased' && isTaskHeartbeatStaleForMetrics(decoded, now)) {
          staleHeartbeatCount += 1;
        }

        // Claim the id so `scanExpiredTasks` cannot race us on it. If the fast path is already
        // processing it, skip and let the next reconciliation tick revisit any remaining orphans.
        if (context.processingOperations.has(decoded.operationId)) continue;
        context.processingOperations.add(decoded.operationId);
        try {
          await endOverdueAttempt(context, options, decoded, now, cleanupWorkflowIndex);
        } finally {
          context.processingOperations.delete(decoded.operationId);
        }
      } catch (error) {
        console.error('[weft] Failed to reconcile leased ledger record — skipping:', error);
      }
    }
    recordTaskStaleHeartbeatMetric(context.metricsCollector, staleHeartbeatCount);
    // A connected Worker can have lost a race for a task that another server won and then gave up.
    // The task waits for a poll here, and nothing else tells that Worker of it.
    for (const queue of new Set(context.registry.getAll().map((worker) => worker.queue))) {
      drainLongPollQueueInBackground(context, options, queue);
    }
  } catch (error) {
    console.error('[weft] Reconciliation scanner error:', error);
  } finally {
    context.reconciliationRunning = false;
  }
}
