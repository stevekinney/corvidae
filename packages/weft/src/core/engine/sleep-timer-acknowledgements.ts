import type { ContextOperationRequest } from '../context.ts';
import type { TimerEntry, WorkflowState } from '../types.ts';
import { wakeBranchSleep } from './branch-sleep-timers.ts';
import { clearPendingAtomicWorkflowCommitSideEffects } from './checkpoint-side-effects.ts';
import { retainDiscardedDurableTimer } from './discarded-timers.ts';
import type {
  DurableInlineOperation,
  EngineInternals,
  SleepTimerAcknowledgementWaiter,
} from './internals.ts';
import { confirmWakeOwnership } from './wake-ownership-guard.ts';

export type SleepTimerAcknowledgement = {
  cancel: () => void;
  promise: Promise<void>;
};

/**
 * Durable sleep timers fire globally — under `ownership: 'workflow-lease'`
 * every engine sharing the store observes the same expired timer, not only
 * the workflow's owner (see ADR 0002's entry-point classification: the
 * scheduler dispatch shell is claim-acquiring only for claim-ACQUIRING
 * branches; this one is claim-REQUIRING and checks for itself). Running
 * `confirmWakeOwnership` FIRST — before `shouldIgnoreUnclaimedSleepTimer`
 * even loads workflow state — matters: on a non-owning engine that state
 * legitimately reads `'running'` (the true owner is actively driving it),
 * which would otherwise hit `shouldIgnoreUnclaimedSleepTimer`'s "fired
 * before ready" throw meant for a same-engine registration race, not a
 * cross-engine ownership miss.
 *
 * A discard is NOT a silent no-op: `handleTimerFired`'s caller — the
 * `Scheduler` — treats a callback that returns without throwing as
 * "processed" and durably deletes the fired timer key
 * (`commitTimerCleanup`, engine-scoped and unfenced on any single workflow's
 * claim, since one tick's cleanup batch can span fired timers from many
 * workflows — see `src/core/engine/index.ts`'s `Scheduler` wiring). If a
 * discarding non-owner let that deletion proceed, it would delete the true
 * owner's only durable record of this fire before the owner ever observes
 * it — see `retainDiscardedDurableTimer`.
 */
export async function handleSleepTimerWithAcknowledgement(
  internals: EngineInternals,
  entry: TimerEntry,
  loadWorkflowState: (workflowId: string) => Promise<WorkflowState | null>,
): Promise<void> {
  if ((await confirmWakeOwnership(internals, entry.workflowId, 'sleep')) === 'discard') {
    await retainDiscardedDurableTimer(entry.id, entry.workflowId, loadWorkflowState);
    return;
  }

  const operationId = entry.id.replace('sleep:', '');
  if (sleepTimerGenerationIsStale(internals, entry)) {
    // The current generation can never adopt this timer. Return normally so
    // the scheduler collects it instead of retrying the obsolete fire forever.
    return;
  }
  // A `ctx.race()` or `ctx.all()` branch owns its sleep: wake it, with no acknowledgement to wait
  // for (see `branch-sleep-timers.ts`).
  if (wakeBranchSleep(internals, entry)) return;
  if (await shouldIgnoreUnclaimedSleepTimer(internals, entry, operationId, loadWorkflowState))
    return;

  if (internals.inlineStrategy === null) {
    resolveSleepTimer(internals, entry);
    return;
  }
  const acknowledgement = createSleepTimerAcknowledgement(
    internals,
    entry.workflowId,
    operationId,
    entry.fireAt,
  );
  const sleepIsWaiting = internals.sleepResolvers.has(`${entry.workflowId}:${operationId}`);
  if (!resolveSleepTimer(internals, entry)) {
    acknowledgement.cancel();
    return;
  }
  await Promise.all([
    acknowledgement.promise,
    sleepIsWaiting || cancelAcknowledgementNothingSettles(),
  ]);

  /**
   * Since this fire was judged above, the replay can have passed the due sleep and waited for
   * something else, or the run can have ended or been suspended. Nothing settles an acknowledgement
   * made after that, and the scheduler, which waits for it, would fire no other timer. So the fire is
   * judged again now that the acknowledgement exists: whatever comes later finds it. Every end is
   * stored before its acknowledgements are settled, so the status shows one that came before.
   */
  async function cancelAcknowledgementNothingSettles(): Promise<void> {
    let replayGoesOn = false;
    try {
      const ignored = await shouldIgnoreUnclaimedSleepTimer(
        internals,
        entry,
        operationId,
        loadWorkflowState,
      );
      const state = ignored ? null : await loadWorkflowState(entry.workflowId);
      replayGoesOn = state?.status === 'running';
    } finally {
      if (!replayGoesOn) {
        forgetFireWithoutResolver(internals, entry.workflowId, operationId);
        acknowledgement.cancel();
      }
    }
  }
}

function forgetFireWithoutResolver(
  internals: EngineInternals,
  workflowId: string,
  operationId: string,
): void {
  for (const fires of [
    internals.sleepTimersFiredWithoutResolver,
    internals.sleepTimerTokensFiredWithoutResolver,
  ]) {
    const workflowFires = fires?.get(workflowId);
    workflowFires?.delete(operationId);
    if (workflowFires?.size === 0) fires.delete(workflowId);
  }
}

function sleepTimerGenerationIsStale(internals: EngineInternals, entry: TimerEntry): boolean {
  const currentToken = internals.checkpoints?.get(entry.workflowId)?.workflowExecutionToken;
  return currentToken !== undefined && entry.workflowExecutionToken !== currentToken;
}

async function shouldIgnoreUnclaimedSleepTimer(
  internals: EngineInternals,
  entry: TimerEntry,
  operationId: string,
  loadWorkflowState: (workflowId: string) => Promise<WorkflowState | null>,
): Promise<boolean> {
  const resolverKey = `${entry.workflowId}:${operationId}`;
  if (internals.sleepResolvers.has(resolverKey) || internals.inlineStrategy === null) return false;

  const durableOperation = internals.durableInlineOperations.get(entry.workflowId);
  if (durableOperationBelongsToAnotherOperation(durableOperation, operationId)) return true;
  if (workflowReplayIsAdvancing(internals, entry.workflowId)) return false;

  const state = await loadWorkflowState(entry.workflowId);
  if (state?.status !== 'running') return true;
  throw new Error(
    `Sleep timer "${entry.id}" fired before workflow "${entry.workflowId}" was ready to consume it.`,
  );
}

function durableOperationBelongsToAnotherOperation(
  durableOperation: DurableInlineOperation | undefined,
  operationId: string,
): boolean {
  if (durableOperation === undefined) return false;
  if (durableOperation.type !== 'sleep') return true;
  return durableOperation.operationId !== operationId;
}

function workflowReplayIsAdvancing(internals: EngineInternals, workflowId: string): boolean {
  const inlineStrategy = internals.inlineStrategy;
  if (inlineStrategy === null) return false;
  return (
    inlineStrategy.waitForWorkflowAdvance(workflowId) !== undefined ||
    inlineStrategy.waitForWorkflowTurn(workflowId) !== undefined
  );
}

function removeWaiter(
  internals: EngineInternals,
  workflowId: string,
  waiter: SleepTimerAcknowledgementWaiter,
): void {
  const workflowWaiters = internals.sleepTimerAcknowledgementWaiters.get(workflowId);
  if (!workflowWaiters) return;
  workflowWaiters.delete(waiter);
  if (workflowWaiters.size === 0) {
    internals.sleepTimerAcknowledgementWaiters.delete(workflowId);
  }
}

export function createSleepTimerAcknowledgement(
  internals: EngineInternals,
  workflowId: string,
  operationId: string,
  fireAt: number,
): SleepTimerAcknowledgement {
  const { promise, reject, resolve } = Promise.withResolvers<void>();
  const waiter: SleepTimerAcknowledgementWaiter = { fireAt, operationId, reject, resolve };
  let workflowWaiters = internals.sleepTimerAcknowledgementWaiters.get(workflowId);
  if (!workflowWaiters) {
    workflowWaiters = new Set();
    internals.sleepTimerAcknowledgementWaiters.set(workflowId, workflowWaiters);
  }
  workflowWaiters.add(waiter);

  return {
    promise,
    cancel: () => {
      removeWaiter(internals, workflowId, waiter);
      resolve();
    },
  };
}

export function recordDurableInlineOperation(
  internals: EngineInternals,
  workflowId: string,
  operation: ContextOperationRequest,
): void {
  const previous = internals.durableInlineOperations.get(workflowId);
  const durableOperation: DurableInlineOperation = {
    operationId: operation.operationId,
    type: operation.type,
    ...workflowExecutionTokenField(internals, workflowId),
    ...(operation.type === 'sleep' && { scheduledFireAt: operation.scheduledFireAt }),
  };
  clearEffectsOnGenerationReplacement(internals, workflowId, previous, durableOperation);
  internals.durableInlineOperations.set(workflowId, durableOperation);

  settleSupersededSleepWaiters(internals, workflowId, durableOperation);
}

function clearEffectsOnGenerationReplacement(
  internals: EngineInternals,
  workflowId: string,
  previous: DurableInlineOperation | undefined,
  current: DurableInlineOperation,
): void {
  // A previous operation without a token belongs to a pre-token run, which a
  // token-bearing current one replaced (COR-1604). A current one without a token
  // only means this engine holds no checkpoint at the moment, so it decides nothing.
  if (
    previous !== undefined &&
    current.workflowExecutionToken !== undefined &&
    previous.workflowExecutionToken !== current.workflowExecutionToken
  ) {
    // Side effects staged by a terminated generation must not ride the first
    // checkpoint of its successor. They were captured under the old run's
    // identity and are no longer safe to attach to this workflow id alone.
    clearPendingAtomicWorkflowCommitSideEffects(internals, workflowId);
  }
}

function settleSupersededSleepWaiters(
  internals: EngineInternals,
  workflowId: string,
  durableOperation: DurableInlineOperation,
): void {
  const workflowWaiters = internals.sleepTimerAcknowledgementWaiters.get(workflowId);
  if (!workflowWaiters) return;
  for (const waiter of workflowWaiters) {
    const stillWaitingOnThisSleep =
      durableOperation.type === 'sleep' && durableOperation.operationId === waiter.operationId;
    const supersededByLaterDeadline =
      stillWaitingOnThisSleep &&
      durableOperation.scheduledFireAt !== undefined &&
      waiter.fireAt < durableOperation.scheduledFireAt;
    if (stillWaitingOnThisSleep && !supersededByLaterDeadline) continue;
    removeWaiter(internals, workflowId, waiter);
    waiter.resolve();
  }
}

function workflowExecutionTokenField(
  internals: EngineInternals,
  workflowId: string,
): { workflowExecutionToken?: string } {
  const token = internals.checkpoints?.get(workflowId)?.workflowExecutionToken;
  return token === undefined ? {} : { workflowExecutionToken: token };
}

export function settleSleepTimerAcknowledgements(
  internals: EngineInternals,
  workflowId: string,
  disposition: 'suspended' | 'terminal',
): void {
  internals.durableInlineOperations.delete(workflowId);
  if (disposition === 'suspended') {
    rejectSleepTimerAcknowledgements(
      internals,
      workflowId,
      new Error(`Workflow "${workflowId}" was suspended before its sleep timer was acknowledged.`),
    );
    return;
  }
  const workflowWaiters = internals.sleepTimerAcknowledgementWaiters.get(workflowId);
  if (!workflowWaiters) return;
  internals.sleepTimerAcknowledgementWaiters.delete(workflowId);
  for (const waiter of workflowWaiters) waiter.resolve();
}

export function acknowledgeSupersededSleepTimers(
  internals: EngineInternals,
  workflowId: string,
  currentDeadline: number,
): void {
  const workflowWaiters = internals.sleepTimerAcknowledgementWaiters.get(workflowId);
  if (!workflowWaiters) return;
  for (const waiter of workflowWaiters) {
    if (waiter.fireAt >= currentDeadline) continue;
    removeWaiter(internals, workflowId, waiter);
    waiter.resolve();
  }
}

export function rejectSleepTimerAcknowledgements(
  internals: EngineInternals,
  workflowId: string,
  error: unknown,
): void {
  const workflowWaiters = internals.sleepTimerAcknowledgementWaiters.get(workflowId);
  if (!workflowWaiters) return;
  internals.sleepTimerAcknowledgementWaiters.delete(workflowId);
  const rejection = error instanceof Error ? error : new Error(String(error));
  for (const waiter of workflowWaiters) waiter.reject(rejection);
}

export function rejectAllSleepTimerAcknowledgements(
  internals: EngineInternals,
  error: Error,
): void {
  for (const workflowId of internals.sleepTimerAcknowledgementWaiters.keys()) {
    rejectSleepTimerAcknowledgements(internals, workflowId, error);
  }
}

export function resolveSleepTimer(internals: EngineInternals, entry: TimerEntry): boolean {
  const operationId = entry.id.replace('sleep:', '');
  const resolverKey = `${entry.workflowId}:${operationId}`;
  const resolver = internals.sleepResolvers.get(resolverKey);
  if (!resolver) {
    recordSleepTimerFireWithoutResolver(internals, entry, operationId);
    return true;
  }

  // Ignore a stale timer left behind by a terminated run that reused this same
  // deterministic operationId. The durable sleep timer outlives terminal cleanup
  // (cleanup only drops the in-memory resolver), so a start-new replacement at
  // the same id+step would otherwise have its sleep resolved early when the old
  // timer fires. The replacement run's own timer fires at its own (>=) deadline.
  if (!sleepTimerMatchesResolver(internals, entry, resolver)) return false;

  internals.sleepResolvers.delete(resolverKey);
  untrackSleepResolver(internals, entry.workflowId, operationId);
  resolver.resolve();
  return true;
}

function recordSleepTimerFireWithoutResolver(
  internals: EngineInternals,
  entry: TimerEntry,
  operationId: string,
): void {
  // A timer can fire between schedule() and resolver registration. Keep its
  // deadline and generation together for the post-registration check.
  let workflowMarkers = internals.sleepTimersFiredWithoutResolver.get(entry.workflowId);
  if (!workflowMarkers) {
    workflowMarkers = new Map();
    internals.sleepTimersFiredWithoutResolver.set(entry.workflowId, workflowMarkers);
  }
  const existing = workflowMarkers.get(operationId);
  const tokenMarkers =
    internals.sleepTimerTokensFiredWithoutResolver?.get(entry.workflowId) ?? new Map();
  const incomingIsCurrent = isCurrentFireToken(
    internals,
    entry.workflowId,
    entry.workflowExecutionToken,
  );
  const existingIsCurrent = isCurrentFireToken(
    internals,
    entry.workflowId,
    tokenMarkers.get(operationId),
  );
  if (shouldReplaceEarlyFireMarker(existing, entry.fireAt, incomingIsCurrent, existingIsCurrent)) {
    workflowMarkers.set(operationId, entry.fireAt);
    tokenMarkers.set(operationId, entry.workflowExecutionToken);
    internals.sleepTimerTokensFiredWithoutResolver?.set(entry.workflowId, tokenMarkers);
  }
}

function isCurrentFireToken(
  internals: EngineInternals,
  workflowId: string,
  token: string | undefined,
): boolean {
  const currentToken =
    internals.durableInlineOperations?.get(workflowId)?.workflowExecutionToken ??
    internals.checkpoints?.get(workflowId)?.workflowExecutionToken;
  return currentToken !== undefined && token === currentToken;
}

function shouldReplaceEarlyFireMarker(
  existingFireAt: number | undefined,
  incomingFireAt: number,
  incomingIsCurrent: boolean,
  existingIsCurrent: boolean,
): boolean {
  if (existingFireAt === undefined) return true;
  if (incomingIsCurrent && !existingIsCurrent) return true;
  return incomingFireAt > existingFireAt && (!existingIsCurrent || incomingIsCurrent);
}

function sleepTimerMatchesResolver(
  internals: EngineInternals,
  entry: TimerEntry,
  resolver: { fireAt: number; workflowExecutionToken?: string },
): boolean {
  if (entry.fireAt < resolver.fireAt) return false;
  // The timer and the resolver are written with the same token by the sleep that
  // owns both, so they match exactly (COR-1604): a resolver without one belongs to
  // a pre-token run, and a token-bearing timer is a different run's.
  if (entry.workflowExecutionToken !== resolver.workflowExecutionToken) return false;
  return (
    resolver.workflowExecutionToken === undefined ||
    internals.checkpoints?.get(entry.workflowId)?.workflowExecutionToken ===
      resolver.workflowExecutionToken
  );
}

function untrackSleepResolver(
  internals: EngineInternals,
  workflowId: string,
  operationId: string,
): void {
  const workflowOperations = internals.sleepResolversByWorkflow.get(workflowId);
  if (!workflowOperations) return;

  workflowOperations.delete(operationId);
  if (workflowOperations.size === 0) internals.sleepResolversByWorkflow.delete(workflowId);
}
