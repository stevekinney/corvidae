import type { TimerEntry, WorkflowState } from '../types.ts';
import { isHeldGenerationAbandoned } from './execution-attempts.ts';
import type { EngineInternals } from './internals.ts';
import { isTerminalWorkflowStatus } from './validation.ts';

/** What to do with a durable timer key once a claim-requiring wake has discarded it. */
export type DiscardedTimerDisposition = 'retain' | 'collect';

/**
 * Decide what a discarded claim-requiring timer fire (ADR 0002's `sleep` and
 * `wait-condition` wake kinds — see `operations-time.ts`'s
 * `resolveConditionTimer` for the second caller) should do with its durable
 * timer key. Shared by both wake kinds because they share the exact same
 * hazard: `commitTimerCleanup` batches deletes across many workflows in one
 * engine-scoped, unfenced write, so a non-owner that discards must not let
 * the Scheduler treat the fire as "processed" while some other engine still
 * needs the same durable record to perform the real wake.
 *
 * "Not locally owned" is not by itself proof the timer is stale, though —
 * `resolveSleepTimer`'s own comment documents that a durable sleep timer
 * OUTLIVES terminal cleanup (cleanup only drops the in-memory resolver, not
 * the durable key). Blindly retaining on every discard would turn an
 * orphaned post-terminal timer into an immortal one: every engine sharing
 * the store would rediscover it, discard it, and retain it again on every
 * Scheduler tick forever. So this reads the workflow's CURRENT persisted
 * status to disambiguate:
 * - `null`, or a terminal status ({@link isTerminalWorkflowStatus}):
 *   `'collect'` — no engine holds or will ever again acquire a claim for
 *   this workflow, so nothing will ever consume this fire; let the
 *   Scheduler's normal cleanup remove the orphaned key, matching
 *   pre-ADR-0002 behavior for an unclaimed timer.
 * - `'suspended'`: `'collect'` — `engine.suspend()`'s durable re-arm
 *   establishes its own fresh timer on resume; the pre-suspend fire being
 *   discarded here is not the one that wakes the resumed run.
 * - any other status (`'running'`, `'pending'`): `'retain'` — some engine
 *   still holds, or will still acquire, a live claim for this workflow;
 *   leave the durable key so that engine's own copy of this same fire
 *   performs the real wake and deletes it for real, bounded by that
 *   engine's own next Scheduler poll.
 */
export async function resolveDiscardedTimerDisposition(
  workflowId: string,
  loadWorkflowState: (workflowId: string) => Promise<WorkflowState | null>,
): Promise<DiscardedTimerDisposition> {
  const state = await loadWorkflowState(workflowId);
  if (state === null) return 'collect';
  if (state.status === 'suspended' || isTerminalWorkflowStatus(state.status)) return 'collect';
  return 'retain';
}

/**
 * Apply {@link resolveDiscardedTimerDisposition} to a discarded claim-requiring
 * timer fire: throws when the durable key must be retained, so the
 * `Scheduler`'s `#processSelectedTimer` catch block treats this fire as
 * `'retry'` — leaving the timer key in storage instead of collecting it —
 * and resolves normally when the workflow is gone, terminal, or suspended,
 * so a genuinely orphaned timer is still collected exactly as it was before
 * this ownership check existed.
 */
export async function retainDiscardedDurableTimer(
  timerId: string,
  workflowId: string,
  loadWorkflowState: (workflowId: string) => Promise<WorkflowState | null>,
): Promise<void> {
  if ((await resolveDiscardedTimerDisposition(workflowId, loadWorkflowState)) !== 'retain') {
    return;
  }
  throw new Error(
    `Durable timer "${timerId}" for workflow "${workflowId}" was discarded by an engine that ` +
      `does not own the run (a lost workflow-lease claim, or a checkpoint compare-and-swap race ` +
      `lost under ownership: 'none'); retaining it in storage for the true owner instead of ` +
      `letting the scheduler delete it.`,
  );
}

/**
 * A generation this engine abandoned after losing a checkpoint compare-and-swap
 * race belongs to the winning engine, so its review, condition, and deadline
 * timers are the winner's to fire. Returns the retention promise (which throws,
 * so the scheduler retries and keeps the durable record) for such a timer, and
 * `undefined` for every other one. Deliberately not `async`: a healthy timer
 * fire takes the path it always did.
 */
export function retainTimerOfAbandonedGeneration(
  internals: EngineInternals,
  entry: TimerEntry,
  loadWorkflowState: (workflowId: string) => Promise<WorkflowState | null>,
): Promise<void> | undefined {
  if (!isHeldGenerationAbandoned(internals, entry.workflowId)) return undefined;
  return retainDiscardedDurableTimer(entry.id, entry.workflowId, loadWorkflowState);
}

/** Fire an execution-deadline timer, unless it belongs to an abandoned generation. Not `async`: see above. */
export function fireExecutionDeadline(
  internals: EngineInternals,
  entry: TimerEntry,
  callbacks: {
    loadWorkflowState: (workflowId: string) => Promise<WorkflowState | null>;
    timeout: (workflowId: string) => Promise<void>;
  },
): Promise<void> {
  return (
    retainTimerOfAbandonedGeneration(internals, entry, callbacks.loadWorkflowState) ??
    callbacks.timeout(entry.workflowId)
  );
}
