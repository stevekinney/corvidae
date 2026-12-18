/**
 * A decision an execution engine took writes Weft's audit entry once (COR-3188), even when the
 * entry was lost after the engine committed the decision: a retry of the same decision by the same
 * decider is answered as Weft answers it and writes the entry, and the dedupe key keeps it to one.
 */
import { CompletableEventTarget } from '@lostgradient/lifecycle';
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { describe, expect, it } from 'bun:test';

import { rejectionOf } from '@lostgradient/testing/promise-outcome';

import { createAuditTrail } from '../audit-trail';
import { BureauError } from '../bureau-errors';
import type { Bureau } from '../bureau-types/facade';
import type {
  BureauReviews,
  PendingReview,
  ResolveReviewInput,
  ReviewResolutionFields,
} from '../bureau-types/reviews';
import type { EngineAuditEntry } from '../tasks/engine-tasks';
import type { AgentExecutionReviews } from '../weft-execution-driver';
import { routeEngineReviews } from './engine-reviews';

const OWNER = 'api-key:alice';
const RUN = 'bureau-run@1';
const REVIEW = `${RUN}/review`;

/** An engine holding one review before its Run's first step, which it closes on a decision. */
function engineHolding(): AgentExecutionReviews {
  let review: PendingReview & ReviewResolutionFields = {
    kind: 'human-wait',
    id: REVIEW,
    runId: RUN,
    sessionId: 'bureau-run',
    agentName: 'echo',
    signalName: 'bureau/session/review',
    prompt: undefined,
    requestedAt: 0,
    ageMilliseconds: 0,
    status: 'pending',
  };
  return {
    owns: (id) => id.startsWith('bureau-'),
    owner: async () => OWNER,
    list: async () => (review.status === 'pending' ? [review] : []),
    get: async () => review,
    resolve: async (input: ResolveReviewInput) => {
      // The engine's own answer to a review no longer pending, as the Temporal driver's.
      if (review.status !== 'pending') {
        throw new BureauError(`No pending review with id "${input.id}"`, 'NOT_FOUND');
      }
      review = { ...review, status: 'approved', resolvedBy: input.principal, resolvedAt: 1 };
      return { id: input.id, kind: 'human-wait', decision: input.decision };
    },
  };
}

/** A real audit trail over memory storage, which honors the entries' dedupe keys. */
function trail() {
  const target = new CompletableEventTarget();
  const bureau = {
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
  } as unknown as Bureau;
  return createAuditTrail(bureau, textValueStore(new MemoryStorage()));
}

describe('a decision an execution engine took', () => {
  const decision = { id: REVIEW, decision: 'approve', principal: OWNER } as const;

  it('writes its entry on a retry when the first write was lost after the commit', async () => {
    const audit = trail();
    let lose = true;
    const reviews = routeEngineReviews({} as BureauReviews, engineHolding(), {
      audit: async (entry: EngineAuditEntry) => {
        // The first write is lost after the engine committed the decision.
        if (lose) {
          lose = false;
          return;
        }
        await audit.record(entry);
      },
    });
    await reviews.resolve(decision);
    expect(await audit.query({ runId: RUN })).toEqual([]);
    const retried = await rejectionOf(reviews.resolve(decision));
    expect(retried).toBeInstanceOf(BureauError);
    expect((retried as BureauError).code).toBe('NOT_FOUND');
    await rejectionOf(reviews.resolve(decision));
    const records = await audit.query({ runId: RUN });
    expect(records.map((record) => [record.type, record.principal])).toEqual([
      ['review.human-wait.approved', OWNER],
    ]);
    audit.dispose();
  });

  it('keeps one entry when a retry follows a write that was kept', async () => {
    const audit = trail();
    const reviews = routeEngineReviews({} as BureauReviews, engineHolding(), {
      audit: (entry) => audit.record(entry),
    });
    await reviews.resolve(decision);
    await rejectionOf(reviews.resolve(decision));
    expect(await audit.query({ runId: RUN })).toHaveLength(1);
    audit.dispose();
  });

  it('writes nothing for a decision another decider lost to', async () => {
    const audit = trail();
    const reviews = routeEngineReviews({} as BureauReviews, engineHolding(), {
      audit: (entry) => audit.record(entry),
    });
    await reviews.resolve(decision);
    await rejectionOf(reviews.resolve({ ...decision, principal: 'api-key:bob' }));
    const records = await audit.query({ runId: RUN });
    expect(records.map((record) => record.principal)).toEqual([OWNER]);
    audit.dispose();
  });
});
