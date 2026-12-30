/**
 * What `/reviews` lists from the merged review list (`review-items.ts`): which reviews wait and
 * which are done, the key each is selected by, the review that follows one, and how a review reads
 * in a row.
 */
import { describe, expect, test } from 'bun:test';

import { REVIEWS_COPY } from '~/src/application/copy/reviews.ts';
import { humanWaitFixture, toolApprovalFixture } from '~/src/lib/bureau-fixtures.test-support.ts';
import type { EngineReview, ListedReview } from '~/src/lib/bureau-reviews.ts';
import {
  decidedByName,
  doneItems,
  inboxKey,
  neighbourKey,
  resolutionLabel,
  resolutionTone,
  resolutionWord,
  reviewKindLabel,
  reviewLineTwo,
  reviewTitle,
  waitingItems,
} from './review-items.ts';

const engine = (overrides: Partial<EngineReview> = {}): EngineReview => ({
  source: 'engine',
  kind: 'engine-review',
  id: 'review-1',
  runId: 'wf-1',
  requestedAt: 5,
  ageMilliseconds: 1,
  status: 'pending',
  reviewType: 'Contract approval',
  reviewers: [],
  allowPartial: false,
  ...overrides,
});

const decided = (overrides: Parameters<typeof toolApprovalFixture>[0] = {}): ListedReview =>
  toolApprovalFixture({
    status: 'approved',
    resolution: { decision: 'approve', decidedBy: 'steve', decidedAt: 9 },
    ...overrides,
  });

describe('the key of a review', () => {
  test('names its source, so a Bureau review and an engine review of one identifier differ', () => {
    expect(inboxKey(engine({ id: 'x' }))).toBe('engine:x');
    expect(inboxKey(toolApprovalFixture({ id: 'x' }))).toBe('bureau:x');
  });
});

describe('what waits', () => {
  test('is the pending reviews, in the order the list gave them', () => {
    const reviews = [toolApprovalFixture({ id: 'b' }), decided({ id: 'c' }), engine({ id: 'a' })];
    expect(waitingItems(reviews).map((item) => item.key)).toEqual(['bureau:b', 'engine:a']);
  });

  test('puts what remote agents ask after the rest, each in the order given', () => {
    const reviews = [
      toolApprovalFixture({ id: 'r1', caller: {} }),
      toolApprovalFixture({ id: 'a' }),
      toolApprovalFixture({ id: 'r2', caller: {} }),
      toolApprovalFixture({ id: 'b' }),
    ];
    expect(waitingItems(reviews).map((item) => item.review.id)).toEqual(['a', 'b', 'r1', 'r2']);
  });

  test('lists a review once, even when the list repeats it', () => {
    const review = toolApprovalFixture({ id: 'b' });
    expect(waitingItems([review, review])).toHaveLength(1);
  });
});

describe('what is done', () => {
  test('is every decided review given, in the order given, and no pending one', () => {
    const items = doneItems([
      decided({ id: 'a' }),
      toolApprovalFixture({ id: 'p' }),
      decided({ id: 'b' }),
    ]);
    expect(items.map((item) => item.key)).toEqual(['bureau:a', 'bureau:b']);
  });
});

describe('the review that follows one', () => {
  const items = waitingItems([
    toolApprovalFixture({ id: 'a' }),
    toolApprovalFixture({ id: 'b' }),
    toolApprovalFixture({ id: 'c' }),
  ]);

  test('is the next one, or the one before when it is last', () => {
    expect(neighbourKey(items, 'bureau:a')).toBe('bureau:b');
    expect(neighbourKey(items, 'bureau:b')).toBe('bureau:c');
    expect(neighbourKey(items, 'bureau:c')).toBe('bureau:b');
  });

  test('is none for a review that is alone or not in the list', () => {
    expect(neighbourKey(items.slice(0, 1), 'bureau:a')).toBeNull();
    expect(neighbourKey(items, 'bureau:zzz')).toBeNull();
  });
});

describe('how a review reads in a row', () => {
  test('is the approval’s question, the question’s prompt, or the type of workflow review', () => {
    expect(reviewTitle(toolApprovalFixture())).toBe('Refund order-1001?');
    expect(reviewTitle(humanWaitFixture({ prompt: 'Which one?' }))).toBe('Which one?');
    expect(reviewTitle(humanWaitFixture({ prompt: undefined }))).toBe(
      REVIEWS_COPY.questionFallback,
    );
    expect(reviewTitle(engine())).toBe('Contract approval');
  });

  test('uses the Codex command and approval type instead of the generic question copy', () => {
    const review = humanWaitFixture({
      child: { childRunId: 'worker', protocol: 'codex', action: 'command', command: 'bun test' },
    });
    expect(reviewTitle(review)).toBe('Run bun test?');
    expect(reviewLineTwo(review, 'Assistant')).toEqual({ kind: 'Command approval', from: 'Codex' });
    expect(resolutionLabel({ ...review, status: 'approved' })).toBe('Approved');
  });

  test('says which kind of review it is', () => {
    expect(reviewKindLabel(toolApprovalFixture())).toBe(REVIEWS_COPY.toolApproval);
    expect(reviewKindLabel(humanWaitFixture())).toBe(REVIEWS_COPY.humanWait);
    expect(reviewKindLabel(engine())).toBe(REVIEWS_COPY.workflowReview);
  });
});

describe('what became of a review, in a word', () => {
  test('is approved, denied or rejected for a tool, and answered for a question', () => {
    expect(resolutionLabel(decided())).toBe('Approved');
    expect(resolutionLabel(decided({ status: 'denied' }))).toBe('Denied');
    expect(resolutionLabel(decided({ status: 'rejected' }))).toBe('Rejected');
    expect(resolutionLabel(humanWaitFixture({ status: 'approved' }))).toBe('Answered');
  });

  test('is closed for a review the Bureau closed itself, and waiting while it waits', () => {
    expect(resolutionLabel(decided({ status: 'revoked' }))).toBe('Closed');
    expect(resolutionLabel(decided({ status: 'expired' }))).toBe('Expired');
    expect(resolutionLabel(decided({ status: 'canceled' }))).toBe('Canceled');
    expect(resolutionWord(decided({ status: 'canceled' }), 'steve')).toBe('Canceled');
    expect(resolutionLabel(humanWaitFixture({ status: 'canceled' }))).toBe('Closed');
    expect(resolutionLabel(toolApprovalFixture())).toBe('Waiting');
  });

  test('keeps the engine’s own words for a workflow review', () => {
    const review = (decision: 'approved' | 'rejected' | 'needs-changes') =>
      engine({
        status: 'completed',
        resolution: { decision, decidedBy: 'ops', decidedAt: 9 },
      });
    expect(resolutionLabel(review('approved'))).toBe('Approved');
    expect(resolutionLabel(review('rejected'))).toBe('Rejected');
    expect(resolutionLabel(review('needs-changes'))).toBe('Changes requested');
    expect(resolutionLabel(engine({ status: 'completed' }))).toBe('Closed');
  });
});

describe('who decided a review', () => {
  test('is the viewer as "you", and anyone else by name, never by identifier', () => {
    const by = (decidedBy: string, decidedByName_?: string) =>
      decidedByName(
        { decidedBy, ...(decidedByName_ === undefined ? {} : { decidedByName: decidedByName_ }) },
        'steve',
      );
    expect(by('steve', 'Steve')).toBe('you');
    expect(by('anonymous:local')).toBe('you');
    expect(by('owner:priya', 'Priya')).toBe('Priya');
    expect(by('owner:priya')).toBe('someone else');
    expect(by('api-key:a2a')).toBe('an API key');
    expect(by('system:expiry')).toBe('Interborough');
  });
});

describe('the dot a decided review carries', () => {
  test('is a success for an approval alone, because a decision is not a failure', () => {
    expect(resolutionTone(decided())).toBe('success');
    expect(resolutionTone(decided({ status: 'denied' }))).toBe('neutral');
    expect(resolutionTone(decided({ status: 'rejected' }))).toBe('neutral');
    expect(resolutionTone(humanWaitFixture({ status: 'approved' }))).toBe('neutral');
    expect(resolutionTone(decided({ status: 'expired' }))).toBe('neutral');
  });

  test('says "by you" after the word when the viewer decided it, and not otherwise', () => {
    expect(resolutionWord(decided(), 'steve')).toBe('Approved by you');
    expect(resolutionWord(decided(), 'someone-else')).toBe('Approved');
    expect(resolutionWord(decided(), undefined)).toBe('Approved');
    expect(resolutionWord(humanWaitFixture({ status: 'approved' }), 'steve')).toBe('Answered');
    expect(
      resolutionWord(
        humanWaitFixture({
          status: 'approved',
          resolution: { decidedBy: 'steve', decidedAt: 9 },
        }),
        'steve',
      ),
    ).toBe('Answered by you');
  });

  test('keeps the plain word for a review the Bureau closed, even under the viewer’s name', () => {
    expect(resolutionWord(decided({ status: 'revoked' }), 'steve')).toBe('Closed');
    expect(resolutionWord(decided({ status: 'expired' }), 'steve')).toBe('Expired');
  });
});

describe('a row’s second line (rows 25x, 07c, COR-2426)', () => {
  test('names the agent by the display name it is given, and says when the call cannot be undone', () => {
    const approval = toolApprovalFixture();
    expect(reviewLineTwo(approval, 'Tool runner')).toEqual({
      kind: REVIEWS_COPY.toolApproval,
      from: 'from Tool runner',
      risk: 'can’t be undone',
    });
  });

  test('says nothing of undoing for a reversible high-risk call, a decided one, or a question', () => {
    const fixture = toolApprovalFixture();
    const reversibleHighRisk = toolApprovalFixture({
      approval: {
        ...fixture.approval,
        action: {
          type: 'approval',
          risk: 'high',
          irreversible: false,
          operation: { kind: 'other' },
        },
      },
    });
    expect(reviewLineTwo(reversibleHighRisk, 'Tool runner').risk).toBeUndefined();
    // A Done row has nothing left to undo (row 25x).
    expect(
      reviewLineTwo(toolApprovalFixture({ status: 'approved' }), 'Tool runner').risk,
    ).toBeUndefined();
    expect(reviewLineTwo(humanWaitFixture(), 'Request human input')).toEqual({
      kind: REVIEWS_COPY.humanWait,
      from: 'from Request human input',
    });
    expect(reviewLineTwo(engine(), undefined)).toEqual({ kind: REVIEWS_COPY.workflowReview });
  });
});
