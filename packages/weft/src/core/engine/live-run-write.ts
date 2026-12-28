import type { BatchOperation } from '@lostgradient/storage';
import { bytesEqual } from '../application-primitive-commit.ts';
import { liveRunCondition } from '../task-ledger/awaited-task.ts';
import {
  commitFencedEngineWrite,
  commitFencedEngineWriteAllowingPreconditionFailure,
} from './fenced-write.ts';
import type { EngineInternals } from './internals.ts';
import { runsActivitiesRemotely } from './remote-activity-routing.ts';

/** Which run a pending-activity write belongs to. */
type OwningRun = {
  readonly workflowId: string;
  readonly workflowExecutionToken?: string | undefined;
};

/**
 * Commit a write that adds a row for `run`, only while that run has not ended, and say whether it
 * did (COR-3668). A purge deletes the rows its scan found, so a row written for an ended run can
 * land after the scan and outlive the run, with an Activity's answer in it.
 *
 * A workflow whose Activities run on the host keeps the plain write it always had.
 */
export async function commitWhileRunIsLive(
  internals: EngineInternals,
  run: OwningRun,
  operations: BatchOperation[],
  onLostRace: () => Error,
): Promise<boolean> {
  const { workflowId, workflowExecutionToken } = run;
  if (!runsActivitiesRemotely(internals, workflowId)) {
    await commitFencedEngineWrite(internals, workflowId, operations, [], onLostRace);
    return true;
  }
  let lost: Uint8Array | undefined;
  for (;;) {
    const live = await liveRunCondition(internals.storage, workflowId, workflowExecutionToken);
    if (live === undefined) return false;
    // A running workflow's record changes often, and losing to such a change is no reason to give
    // up. Losing while it stayed the same is.
    if (lost !== undefined && bytesEqual(lost, live.expectedValue)) throw onLostRace();
    const committed = await commitFencedEngineWriteAllowingPreconditionFailure(
      internals,
      workflowId,
      operations,
      [live],
    );
    if (committed) return true;
    lost = live.expectedValue;
  }
}
