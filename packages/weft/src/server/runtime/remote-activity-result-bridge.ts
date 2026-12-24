/**
 * Delivers a resolved remote-worker task result into a workflow's parked
 * `ctx.run()` operation (COR-152).
 *
 * **Durability (acceptance criterion 6).** The durable task ledger's
 * terminal record only ever carries a `resultDigest`
 * (`task-ledger-completion.ts`'s module doc comment) — never the real
 * value/error. Correctness therefore does NOT depend on this module running
 * before a crash: {@link buildTerminalResolutionWrites} builds the same
 * durable async-activity resolution record `completeAsyncActivity`/
 * `failAsyncActivity` themselves persist
 * (`core/engine/async-activity-records.ts`'s `buildAsyncActivityResolutionWrite`),
 * and every terminal-producing ledger transition — completion,
 * retry-exhaustion, and both cancellation paths — co-commits it in the SAME
 * `conditionalBatch` as the ledger transition itself (see
 * `task-ledger-completion.ts`, `task-reconciliation.ts`, and `task-dispatch.ts`'s
 * `cancelTask`). A crash strictly between the ledger commit and this
 * bridge's call therefore never loses the value: on recovery,
 * `recoverPendingAsyncActivities` reloads the resolution record and queues
 * it, and replay re-parking on the same deterministic token adopts it — the
 * exact mechanism an application's own `ctx.completeAsync()` callback
 * already relies on for the identical crash window.
 *
 * This module's `tellParkedWorkflow` remains the LATENCY path: it
 * calls `engine.completeAsyncActivity`/`failAsyncActivity` immediately so a
 * live, in-process engine resumes the workflow without waiting for a future
 * `recoverAll()`. Gated by `isPendingAsyncActivityToken` (a live in-memory
 * check) so a standalone `WeftServer.dispatchTask` task with no workflow
 * behind it is untouched, exactly as before COR-152.
 *
 * @module server/runtime/remote-activity-result-bridge
 */

import type { BatchOperation } from '@lostgradient/storage';
import type { RegistryAgnosticEngine } from '../../core/engine.ts';
import { AsyncActivityCancelledError } from '../../core/engine/async-activity-cancellation.ts';
import { buildAsyncActivityResolutionWrite } from '../../core/engine/async-activity-records.ts';
import { isPendingAsyncActivityTokenForWorkflowExecution } from '../../core/engine/pending-async-activity-token.ts';
import type { RemoteTaskRecord, RemoteTaskTerminal } from '../../core/task-ledger/task-ledger.ts';

type RemoteActivityResultOutcome =
  | Readonly<{ status: 'completed'; value: unknown }>
  | Readonly<{ status: 'failed'; error: string; failureCategory?: 'application' | 'cancellation' }>;

/**
 * Build the extra batch operation(s) a terminal-producing ledger transition
 * must co-commit, in the SAME `conditionalBatch`, to durably carry the real
 * outcome for whichever workflow's `ctx.run()` this `operationId` belongs
 * to. Gated ONLY on `workflowId` being present on the record — not on
 * `isPendingAsyncActivityToken` — because the process committing the
 * terminal transition may not be (and after a crash, is never) the process
 * that holds the in-memory pending-token entry; the durable ledger and the
 * durable async-activity keyspace must agree independent of any one
 * process's live state.
 *
 * Safe to call unconditionally for a `workflowId`-carrying standalone
 * `dispatchTask` call with no matching `ctx.run()` token: the resulting
 * resolution record is a harmless orphan under that workflow's
 * `async-act:v1:` prefix — nothing ever derives that exact token to take
 * it, and normal terminal cleanup (`cleanupTerminalWorkflowDurableState`
 * sweeping `asyncActivityWorkflowPrefix`) removes it once the workflow
 * itself terminates.
 */
export function buildTerminalResolutionWrites(
  record: RemoteTaskRecord,
  value?: unknown,
): readonly BatchOperation[] {
  if (record.state !== 'terminal' || record.workflowId === undefined) return [];
  return [
    buildAsyncActivityResolutionWrite(
      record.workflowId,
      record.operationId,
      terminalOutcome(record, value),
      record.operationId,
      record.workflowExecutionToken,
    ),
  ];
}

/**
 * What a workflow is told about a finished task. The durable write and the live call both derive
 * it from the terminal record, so a recovered workflow hears what a running one would have.
 * `value` is the completed result, which the record holds only as a digest.
 */
function terminalOutcome(record: RemoteTaskTerminal, value?: unknown): RemoteActivityResultOutcome {
  if (record.disposition === 'cancelled') {
    return failure(record.cancellationReason, 'cancellation');
  }
  if (record.disposition === 'retryExhausted') return failure(record.error);
  if (record.status === 'completed') return { status: 'completed', value };
  const requested = record.cancellationRequestedAt !== undefined;
  return failure(
    record.error ?? 'Remote activity failed',
    requested ? 'cancellation' : 'application',
  );
}

function failure(
  error: string,
  failureCategory: 'application' | 'cancellation' = 'application',
): RemoteActivityResultOutcome {
  return { status: 'failed', error, failureCategory };
}

/**
 * The one step that tells the workflow parked on a task that it has ended, for immediate
 * (same-process) resumption. Call it after the terminal record is durable. A no-op (not an error)
 * when the task's `operationId` is not currently a pending async-activity token: either it is a
 * standalone task with no workflow behind it, or (a legitimate race) the token was already
 * consumed by a concurrent delivery.
 */
export async function tellParkedWorkflow(
  engine: RegistryAgnosticEngine,
  record: RemoteTaskTerminal,
  value?: unknown,
): Promise<void> {
  const { operationId, workflowExecutionToken } = record;
  if (!isPendingAsyncActivityTokenForWorkflowExecution(engine, operationId, workflowExecutionToken))
    return;

  const outcome = terminalOutcome(record, value);
  try {
    if (outcome.status === 'completed') {
      await engine.completeAsyncActivity(operationId, outcome.value);
    } else {
      const Failure =
        outcome.failureCategory === 'cancellation' ? AsyncActivityCancelledError : Error;
      await engine.failAsyncActivity(operationId, new Failure(outcome.error));
    }
  } catch (error) {
    // `AsyncActivityTokenNotFoundError` means the token was consumed between the
    // check above and this call: a concurrent delivery of the same result won.
    // Any other rejection, such as the engine's acknowledgement write throwing,
    // leaves the live workflow parked (COR-3581). The outcome is still durable
    // in the co-committed resolution record (above), so recovery delivers it.
    console.error(
      `[weft] Remote activity result bridge could not deliver operation "${operationId}" to its parked workflow:`,
      error,
    );
  }
}
