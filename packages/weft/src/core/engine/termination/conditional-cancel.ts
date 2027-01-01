/**
 * The condition of `engine.cancel(workflowId, { expected })`: a cancel that takes effect only while
 * the run is still in the state, and in the hands, that its caller decided on.
 *
 * The condition is part of the batch that ends the run. A cancel without one stops the run in this
 * process before it writes. This one may turn out to change nothing, so it stops the run here only
 * once the record it is about to replace has the expected status and this engine's own claim is the
 * expected one, or it has none and none is expected. Every other run is stopped once its end is stored.
 *
 * @module core/engine/termination/conditional-cancel
 */
import type { ConditionalBatchCondition } from '@lostgradient/storage';
import { KEYS } from '../../../storage/keys.ts';
import type { CancelWorkflowExpectation, WorkflowState } from '../../types.ts';
import type { EngineInternals } from '../internals.ts';
import { encodeEpoch } from '../lease-codec.ts';
import { hasQueuedInlineWorkflowStart } from '../local-execution.ts';
import { bytesEqual } from './terminal-fence.ts';

export type CancelGuard = {
  /** What has to hold of the run's claim for the ending batch to commit. */
  readonly condition: ConditionalBatchCondition;
  /** Whether `state` has another status than the expected one. */
  readonly refuses: (state: WorkflowState) => boolean;
  /** Stops the run in this process if this engine's own claim, or its lack of one, is the expected one. */
  readonly stopIfExpected: () => void;
  /** Stops the run in this process, once its end is stored. */
  readonly stop: () => void;
  /** Whether the run's claim is another one now, which is why a commit was lost. */
  readonly claimChanged: () => Promise<boolean>;
  /** What another try is to expect: a launch dropped here is stored as `running`. */
  readonly expectedStill: () => CancelWorkflowExpectation;
};

/**
 * Guards one cancel of `workflowId`. `stopLocally` stops the run in this process and says whether
 * that dropped a launch which was still queued.
 */
export function guardCancel(
  internals: EngineInternals,
  workflowId: string,
  expected: CancelWorkflowExpectation,
  stopLocally: () => boolean,
): CancelGuard {
  // The epoch stays stored when its claim is released, so it also tells of an engine that took the
  // run and let go of it again. No epoch is stored for a run that no engine ever claimed.
  const condition: ConditionalBatchCondition = {
    key: KEYS.workflowOwnerEpoch(workflowId),
    expectedValue: expected.claimEpoch === null ? null : encodeEpoch(expected.claimEpoch),
  };
  let stopped = false;
  let droppedLaunch = false;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    droppedLaunch = stopLocally();
  };
  return {
    condition,
    refuses: (state) => {
      // As `engine.get()` reads it: a launch still queued in this process has not begun.
      const queued = droppedLaunch || hasQueuedInlineWorkflowStart(internals, workflowId);
      const status = state.status === 'running' && queued ? 'pending' : state.status;
      return status !== expected.status;
    },
    stopIfExpected: () => {
      const own = internals.workflowClaimRegistry?.currentEpoch(workflowId) ?? null;
      if (own === expected.claimEpoch) stop();
    },
    stop,
    claimChanged: async () =>
      !bytesEqual(await internals.storage.get(condition.key), condition.expectedValue),
    expectedStill: () => (droppedLaunch ? { ...expected, status: 'running' } : expected),
  };
}
