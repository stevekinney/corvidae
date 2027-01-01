/**
 * The approvals a child run that is not an Operative agent puts to a person. A tool that hands work
 * to another agent runtime opens one with {@link ChildApprovals.request} and waits: the question
 * lists as a `human-wait` review of the parent run (so the parent's owner reads and answers it), and
 * the answer goes straight back to the waiting tool.
 *
 * Nothing here is persisted but what a decision and a closing already write: the audit entry and the
 * resolved-review record. A review is pending only while its tool call waits in this process, so a
 * restart leaves none, and an answer to a review that has ended finds nothing to answer.
 *
 * @module child-approvals
 */

import type {
  ChildApprovalDecision,
  ChildApprovalGate,
  ChildApprovalRequest,
} from '@lostgradient/operative';

import type {
  PendingHumanWaitReview,
  ResolveReviewInput,
  ResolveReviewResult,
} from './bureau-types/reviews';

/** The prefix of a child approval review's id: `child-approval:<parentRunId>:<childRunId>:<requestId>`. */
export const CHILD_APPROVAL_ID_PREFIX = 'child-approval:';

/** The `signalName` of a child approval review. Nothing is signalled; it names the kind of question. */
const CHILD_APPROVAL_SIGNAL_NAME = 'child-approval';

/** Who closes a review the child stopped waiting on. */
export const CHILD_APPROVAL_CLOSING_ACTOR = 'system:child-run';

/** The id of the review a request opens. */
function childApprovalReviewId(
  input: Pick<ChildApprovalRequest, 'parentRunId' | 'childRunId' | 'requestId'>,
): string {
  return `${CHILD_APPROVAL_ID_PREFIX}${input.parentRunId}:${input.childRunId}:${input.requestId}`;
}

/** What {@link createChildApprovals} reads from the Bureau around it. */
export type ChildApprovalsDependencies = {
  /** When a review is asked, and how old it is, on the runtime's clock. */
  readonly now: () => number;
  /** When a chat says a review was decided: the display clock's time, when the Bureau has one. */
  readonly shownNow: () => number;
  /** The session and agent of the run whose tool call started the child, as this process holds them. */
  readonly parentOf: (runId: string) => {
    readonly sessionId?: string | undefined;
    readonly agentName?: string | undefined;
  };
  /** Whether an API key's words are behind the run, so that no remembered answer counts for it. */
  readonly isKeyRun: (runId: string) => Promise<boolean>;
  /** The owner of the run, whom the live `review.requested` event names. */
  readonly ownerOf: (runId: string) => Promise<string>;
  /** Tells whoever follows the parent that a person is asked. */
  readonly announce: (review: PendingHumanWaitReview, owner: string) => void;
  /**
   * Records a decision: its audit entry, its resolved-review record and its live event. Throws when
   * the decision could not be recorded, which leaves the review pending.
   */
  readonly recordDecision: (
    review: PendingHumanWaitReview,
    decision: ResolveReviewInput['decision'],
    principal: string,
    reason: string | undefined,
    surface: ResolveReviewInput['decisionSurface'],
  ) => Promise<void>;
  /** Records the closing of a review nobody answered: its `canceled` audit entry and live event. */
  readonly recordClosed: (review: PendingHumanWaitReview) => Promise<void>;
  readonly createError: (message: string, code: 'BAD_REQUEST' | 'NOT_FOUND') => Error;
};

type Entry = {
  readonly review: PendingHumanWaitReview;
  readonly signal: AbortSignal;
  readonly settle: (decision: ChildApprovalDecision) => void;
  /** Closes the review unanswered, unless a decision is being recorded. */
  readonly close: () => void;
  /** `deciding` while a decision is being recorded: a close then waits for it. */
  state: 'pending' | 'deciding';
};

/** The child approval reviews of this process. */
export function createChildApprovals(dependencies: ChildApprovalsDependencies) {
  const open = new Map<string, Entry>();

  function aged(review: PendingHumanWaitReview): PendingHumanWaitReview {
    return { ...review, ageMilliseconds: dependencies.now() - review.requestedAt };
  }

  /** The pending reviews, oldest first. */
  function list(): PendingHumanWaitReview[] {
    return [...open.values()].map((entry) => aged(entry.review));
  }

  function find(id: string): PendingHumanWaitReview | undefined {
    const entry = open.get(id);
    return entry === undefined ? undefined : aged(entry.review);
  }

  async function requestDecision(input: ChildApprovalRequest): Promise<ChildApprovalDecision> {
    // A child that no longer waits has nothing to ask a person.
    if (input.signal.aborted) return { outcome: 'closed' };
    if (input.parentRunId === '') {
      throw dependencies.createError(
        'A child approval needs the run that started the child.',
        'BAD_REQUEST',
      );
    }
    const id = childApprovalReviewId(input);
    if (open.has(id)) {
      throw dependencies.createError(`Review "${id}" is already open.`, 'BAD_REQUEST');
    }
    const owner = await dependencies.ownerOf(input.parentRunId);
    if (input.signal.aborted) return { outcome: 'closed' };
    // Read again after the await: another request may have taken the id meanwhile.
    if (open.has(id)) {
      throw dependencies.createError(`Review "${id}" is already open.`, 'BAD_REQUEST');
    }
    const parent = dependencies.parentOf(input.parentRunId);
    const now = dependencies.now();
    const requestedAt = input.requestedAt;
    const review: PendingHumanWaitReview = {
      kind: 'human-wait',
      id,
      runId: input.parentRunId,
      ...(parent.sessionId === undefined ? {} : { sessionId: parent.sessionId }),
      agentName: parent.agentName,
      signalName: CHILD_APPROVAL_SIGNAL_NAME,
      prompt: input.prompt,
      child: {
        childRunId: input.childRunId,
        protocol: input.protocol,
        action: input.action,
        ...(input.command === undefined ? {} : { command: input.command }),
        ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
        ...(input.changes === undefined ? {} : { changes: input.changes }),
        ...(input.fileCount === undefined ? {} : { fileCount: input.fileCount }),
        ...(input.insideFolder === undefined ? {} : { insideFolder: input.insideFolder }),
        ...(input.hostFolder === undefined ? {} : { hostFolder: input.hostFolder }),
        ...(input.grantRoot === undefined ? {} : { grantRoot: input.grantRoot }),
        ...(input.reason === undefined ? {} : { reason: input.reason }),
        ...(input.rememberScope === undefined ? {} : { rememberScope: input.rememberScope }),
      },
      requestedAt:
        requestedAt !== undefined && Number.isFinite(requestedAt) && requestedAt > 0
          ? Math.min(requestedAt, now)
          : now,
      ageMilliseconds: 0,
      status: 'pending',
    };
    return new Promise<ChildApprovalDecision>((resolve) => {
      const close = (): void => {
        // A decision being recorded is the review's end: the answer it holds is delivered.
        if (open.get(id) !== entry || entry.state === 'deciding') return;
        open.delete(id);
        if (input.detaching?.aborted) {
          resolve({ outcome: 'closed' });
          return;
        }
        void dependencies.recordClosed(review).then(
          () => resolve({ outcome: 'closed' }),
          () => resolve({ outcome: 'closed' }),
        );
      };
      const entry: Entry = {
        review,
        signal: input.signal,
        close,
        state: 'pending',
        settle: (outcome) => {
          input.signal.removeEventListener('abort', close);
          resolve(outcome);
        },
      };
      open.set(id, entry);
      input.signal.addEventListener('abort', close, { once: true });
      dependencies.announce(review, owner);
    });
  }

  /**
   * Decides the review `input.id` names. A review that is not pending in this process (decided,
   * closed because its child stopped waiting, or lost with a restart) is `NOT_FOUND`, and nothing is
   * delivered or audited.
   */
  async function decide(input: ResolveReviewInput): Promise<ResolveReviewResult> {
    const entry = open.get(input.id);
    if (entry === undefined || entry.state !== 'pending') {
      throw dependencies.createError(`No pending review with id "${input.id}"`, 'NOT_FOUND');
    }
    if (
      input.remember === true &&
      (input.decision !== 'approve' || entry.review.child?.rememberScope === undefined)
    ) {
      throw dependencies.createError(
        'This child review does not offer a remembered approval.',
        'BAD_REQUEST',
      );
    }
    // Claimed before the first await, so a second answer finds the review taken.
    entry.state = 'deciding';
    try {
      await dependencies.recordDecision(
        entry.review,
        input.decision,
        input.principal,
        input.reason,
        input.decisionSurface,
      );
    } catch (error) {
      entry.state = 'pending';
      // The child stopped waiting while the decision was being recorded, and its close was held back.
      if (entry.signal.aborted) entry.close();
      throw error;
    }
    open.delete(input.id);
    const receipt =
      input.decisionSurface === undefined
        ? {}
        : { decisionSurface: input.decisionSurface, decidedAt: dependencies.shownNow() };
    entry.settle(
      input.decision === 'approve'
        ? { outcome: 'approve', ...receipt, ...(input.remember === true ? { remember: true } : {}) }
        : {
            outcome: 'deny',
            ...receipt,
            ...(input.reason === undefined ? {} : { reason: input.reason }),
          },
    );
    return { id: input.id, kind: 'human-wait', decision: input.decision };
  }

  const gate: ChildApprovalGate = {
    async request(input) {
      const decision = await requestDecision(input);
      return decision.outcome;
    },
    requestDecision,
    mayRemember: async (runId) => !(await dependencies.isKeyRun(runId)),
  };

  /** Closes, unanswered, every review of `runId`; a decision already being recorded stands. */
  function closeOf(runId: string): void {
    for (const entry of open.values()) if (entry.review.runId === runId) entry.close();
  }

  return { gate, list, find, resolve: decide, closeOf };
}
