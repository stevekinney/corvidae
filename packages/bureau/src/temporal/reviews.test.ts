import { AsyncLocalStorage } from 'node:async_hooks';

import { expect, it } from 'bun:test';

import {
  sessionMemoKey,
  sessionReviewsQuery,
  sessionWorkflowName,
  type SessionIdentity,
  type SessionReviews,
} from './contract';
import { createTemporalReviews, type TemporalReviewRun } from './reviews';

const SERVED = `bureau-${'a'.repeat(64)}@00000000-0000-4000-8000-000000000001`;
const GONE = `bureau-${'b'.repeat(64)}@00000000-0000-4000-8000-000000000002`;

function identityOf(runId: string): SessionIdentity {
  return {
    version: 1,
    scope: 'scope',
    principal: 'owner',
    sessionId: runId.split('@')[0] ?? runId,
    commandId: runId,
    digest: '0'.repeat(64),
  };
}

/** What the served Run answers: one held call, pending. */
const servedReviews: SessionReviews = {
  agentName: 'agent',
  reviews: [
    {
      kind: 'tool-approval',
      wait: { reviewId: `${SERVED}/approval/call-1`, revision: 1, callId: 'call-1' },
      requestedAt: 1,
      status: 'pending',
      approval: {
        callId: 'call-1',
        toolName: 'transfer',
        arguments: { id: 'served' },
        approvalToken: 'token',
        approvalBinding: { expiresAt: Number.MAX_SAFE_INTEGER },
      } as never,
    },
  ],
};

it('leaves out of the review list a Run whose Worker is gone, under its deadline', async () => {
  // The deadline the client applies to the calls made inside `withDeadline`, as a Temporal
  // client's connection keeps it for every call in that scope.
  const deadlines = new AsyncLocalStorage<number>();
  /** Each call to a Run that carried no deadline, so a Run no Worker serves could hold it. */
  const unbounded: string[] = [];
  const client = {
    workflow: {
      withDeadline: <R>(deadline: number | Date, work: () => Promise<R>) =>
        deadlines.run(Number(deadline), work),
      list: () =>
        (async function* () {
          for (const runId of [SERVED, GONE]) {
            const [workflowId, executionRunId] = runId.split('@');
            yield {
              type: sessionWorkflowName,
              workflowId,
              runId: executionRunId,
              memo: { [sessionMemoKey]: identityOf(runId) },
            };
          }
        })(),
    },
  };
  const run = async (runId: string): Promise<TemporalReviewRun> => {
    if (deadlines.getStore() === undefined) unbounded.push(`describe ${runId}`);
    const query = async (name: string): Promise<SessionReviews> => {
      expect(name).toBe(sessionReviewsQuery);
      const deadline = deadlines.getStore();
      if (deadline === undefined) unbounded.push(`query ${runId}`);
      if (runId !== GONE) return servedReviews;
      // No Worker answers the Query: the server fails it once its deadline passes.
      if (deadline === undefined) throw new Error('The Query was sent with no deadline.');
      return new Promise<never>((_resolve, reject) => {
        setTimeout(
          () => reject(new Error('Deadline exceeded')),
          Math.max(0, deadline - Date.now()),
        );
      });
    };
    return {
      handle: { query },
      description: { startTime: new Date(0) },
      identity: identityOf(runId),
      reference: { run: { id: runId }, session: { id: identityOf(runId).sessionId } },
    } as unknown as TemporalReviewRun;
  };
  const reviews = createTemporalReviews({
    scope: 'scope',
    client: client as never,
    ownsRun: () => true,
    run,
    decide: () => {
      throw new Error('Nothing is decided here.');
    },
    listTimeoutMilliseconds: 20,
  });
  const listed = await reviews.list();
  expect(listed.map((review) => review.id)).toEqual([`${SERVED}/approval/call-1`]);
  expect(unbounded).toEqual([]);
});
