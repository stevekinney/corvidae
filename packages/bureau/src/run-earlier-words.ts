/**
 * COR-3235 — the words written before a run that its requests carry, and whose they are. A run has
 * none only when Bureau can show it; whatever cannot be placed is not known.
 *
 * A chat's run takes its chat's people onto its own record as it starts, and a run that starts
 * another passes its record on, so a subagent holds the people of the chat above it. A goal's
 * attempt takes the attempt before it, here.
 */
import type { SessionStore } from '@lostgradient/operative';

import { goalAttemptRunId, goalSessionId } from './goal-state';
import {
  combineContributions,
  type Contribution,
  type RunContributorStore,
} from './run-contributors';
import { isTaskOrigin, type StoredTaskOrigin, taskOriginParentOf } from './task-origin';

/**
 * Whether `origin` is that of a run another run or a goal started, which is sent no chat's history:
 * what it is sent that others wrote is on its record from its start.
 */
export function startedByAnotherRun(origin: StoredTaskOrigin | null | undefined): boolean {
  return taskOriginParentOf(origin) !== null && isTaskOrigin(origin);
}

/**
 * The people whose words attempt `attemptIndex` of goal `goalRunId` is sent from before it: those of
 * the attempt before, which holds everyone before that, and whoever wrote in the goal's sessions.
 */
export async function earlierAttemptsContribution(
  reads: {
    readonly records: Pick<RunContributorStore, 'recordedContribution' | 'chats'>;
    readonly sessions: Pick<SessionStore, 'load'> | undefined;
  },
  goalRunId: string,
  attemptIndex: number,
): Promise<Contribution> {
  const { records, sessions } = reads;
  const before =
    attemptIndex === 0
      ? []
      : await records.recordedContribution(goalAttemptRunId(goalRunId, attemptIndex - 1));
  const attempts = goalAttemptRunId(goalRunId, 0).slice(0, -1);
  const written = await Promise.all(
    [...new Set([goalSessionId(goalRunId, 0), goalSessionId(goalRunId, attemptIndex)])].map(
      async (sessionId) => {
        const session = await sessions?.load(sessionId);
        if (session === undefined) return [];
        const recorded = await records.chats.recorded(sessionId, session.incarnation);
        if (recorded !== undefined) return recorded.known ? recorded.people : undefined;
        // With no record, only the goal's own attempts may have written here.
        return session.runs.every((ref) => ref.runId.startsWith(attempts)) ? [] : undefined;
      },
    ),
  );
  return combineContributions(before, ...written);
}
