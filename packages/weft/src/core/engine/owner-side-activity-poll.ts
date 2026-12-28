/**
 * Owner-side polling of the answers to Activities that ran on a remote Worker (COR-3679), for
 * `ownership: 'workflow-lease'`.
 *
 * A Worker answers the server its socket is connected to. When another engine holds the workflow,
 * that server records the answer beside the task's terminal record and can tell nobody: the parked
 * workflow is in the other process. So the engine that holds the workflow looks for recorded answers
 * itself, on the cadence that renews its claims, as it does for signals and updates.
 *
 * Delivery consumes the pending token before anything resumes, so an answer that this poll and the
 * server in the same process both find resumes the workflow once.
 *
 * @module core/engine/owner-side-activity-poll
 */

import {
  AsyncActivityTokenNotFoundError,
  resolvePendingAsyncActivity,
  type AsyncActivityResolutionCallbacks,
} from './async-activity-completion.ts';
import {
  readAsyncActivityResolution,
  type PendingAsyncActivity,
} from './async-activity-records.ts';
import {
  isAsyncActivityResolutionQueued,
  shouldBufferPendingAsyncActivityResolution,
} from './async-activity-resolution-queue.ts';
import type { EngineInternals } from './internals.ts';
import { runsActivitiesRemotely } from './remote-activity-routing.ts';

/** What {@link runOwnerSideActivityPoll} needs from an engine. */
export type OwnerSideActivityPollTarget = {
  /** The Activities that workflows this engine holds are parked on. */
  listPendingActivities(): readonly PendingAsyncActivity[];
  /** Resume the workflow with the recorded answer. `false` when there is none to deliver yet. */
  deliverRecordedAnswer(pending: PendingAsyncActivity): Promise<boolean>;
};

/** One parked Activity's outcome within a single pass. */
export type OwnerSideActivityPollOutcome = { workflowId: string; token: string } & (
  { status: 'delivered' } | { status: 'no-answer' } | { status: 'failed'; error: unknown }
);

/** The result of one {@link runOwnerSideActivityPoll} pass. */
export type OwnerSideActivityPollResult = {
  startedAt: number;
  finishedAt: number;
  outcomes: OwnerSideActivityPollOutcome[];
  /** How many of `outcomes` are `delivered`. */
  deliveredCount: number;
};

/**
 * Look once for the answer to each parked Activity and deliver those that are there. An answer that
 * cannot be read or delivered is an outcome, and never keeps the pass from the next Activity.
 */
export async function runOwnerSideActivityPoll(options: {
  target: OwnerSideActivityPollTarget;
  getNow: () => number;
}): Promise<OwnerSideActivityPollResult> {
  const { target, getNow } = options;
  const startedAt = getNow();
  const outcomes: OwnerSideActivityPollOutcome[] = [];
  for (const pending of target.listPendingActivities()) {
    const { workflowId, token } = pending;
    try {
      const delivered = await target.deliverRecordedAnswer(pending);
      outcomes.push({ workflowId, token, status: delivered ? 'delivered' : 'no-answer' });
    } catch (error) {
      outcomes.push({ workflowId, token, status: 'failed', error });
    }
  }
  return {
    startedAt,
    finishedAt: getNow(),
    outcomes,
    deliveredCount: outcomes.filter(({ status }) => status === 'delivered').length,
  };
}

/** The poll's view of a real engine. */
export function createOwnerSideActivityPollTarget(
  internals: EngineInternals,
  callbacks: AsyncActivityResolutionCallbacks,
): OwnerSideActivityPollTarget {
  const isHeld = (workflowId: string) =>
    (internals.workflowClaimRegistry?.currentEpoch(workflowId) ?? null) !== null;
  return {
    listPendingActivities: () =>
      [...internals.pendingAsyncActivities.values()].filter(
        ({ workflowId }) => isHeld(workflowId) && runsActivitiesRemotely(internals, workflowId),
      ),
    async deliverRecordedAnswer(pending) {
      const { workflowId, token, workflowExecutionToken } = pending;
      // A replay that has yet to reach this Activity adopts a recorded answer when it does.
      const replayAdoptsIt = () =>
        shouldBufferPendingAsyncActivityResolution(internals, workflowId) ||
        isAsyncActivityResolutionQueued(internals, pending);
      if (replayAdoptsIt()) return false;
      const resolution = await readAsyncActivityResolution(internals, workflowId, token);
      if (resolution === undefined) return false;
      // A workflow ID can be used again, and its Activities then have the same tokens: an answer
      // counts only for the run that asked.
      if (resolution.workflowExecutionToken !== workflowExecutionToken) return false;
      // The read took time. From here to the consumption of the token nothing else can run.
      if (internals.pendingAsyncActivities.get(token) !== pending || replayAdoptsIt()) return false;
      try {
        await resolvePendingAsyncActivity(
          internals,
          token,
          resolution.outcome,
          callbacks,
          resolution.originalReason,
        );
        return true;
      } catch (error) {
        // The claim was lost, or the run ended, while the consumption was written.
        if (error instanceof AsyncActivityTokenNotFoundError) return false;
        throw error;
      }
    },
  };
}
