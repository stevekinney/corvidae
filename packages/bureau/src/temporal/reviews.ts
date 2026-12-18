/**
 * `bureau.reviews` for the Runs of a Temporal-backed Bureau (COR-3184): the pending reviews of
 * every session Run of the Bureau, read from visibility and from each Run, one review read by its
 * ID, and a decision routed to the driver's own `review`. Nothing here authorizes a caller: as on
 * Weft, the management operations check each review's owner, which `owner` reads from the Run's
 * memo.
 */
import { randomUUID } from 'node:crypto';

import type { Client, WorkflowExecutionDescription, WorkflowHandle } from '@temporalio/client';

import { decisionSurfaceField, decisionSurfaceOf } from '../approval-decision-metadata';
import { BureauError, ReviewAlreadyResolvedError, ReviewRoundChangedError } from '../bureau-errors';
import type {
  PendingReview,
  ResolveReviewInput,
  ResolveReviewResult,
  ReviewResolutionFields,
} from '../bureau-types/reviews';
import type {
  AgentExecutionDriver,
  AgentExecutionReference,
  AgentExecutionReviews,
} from '../weft-execution-driver';
import { sessionIdentityOf } from './contexts';
import {
  childSessionWorkflowName,
  contextSessionWorkflowName,
  goalAttemptWorkflowName,
  type HeldApprovalQuery,
  type ReviewCommand,
  type SessionIdentity,
  type SessionReviewRecord,
  type SessionReviews,
  type SessionState,
  sessionHeldApprovalQuery,
  sessionReviewUpdate,
  sessionReviewsQuery,
  sessionStateQuery,
  sessionWorkflowName,
} from './contract';

/** A Run of this Bureau, as the driver reads it from its run ID. */
export interface TemporalReviewRun {
  readonly handle: WorkflowHandle;
  readonly description: WorkflowExecutionDescription;
  readonly identity: SessionIdentity;
  readonly reference: AgentExecutionReference;
}

/**
 * What a decision `bureau.reviews.resolve` routes to the driver carries beside its command: who
 * decides it, and what the caller named, which a matching review policy asks about as Weft's
 * `policyForDecision` does (COR-3184).
 */
export interface RoutedDecision {
  /** The caller `bureau.reviews.resolve` names, which the Run records as the decider. */
  readonly decider: string;
  /** Whether the caller named the round it read; the command carries the Run's own otherwise. */
  readonly roundNamed: boolean;
  /** Whether the caller asked for the decision to be remembered. */
  readonly remember: boolean;
  /** Whether the caller's input names `arguments`, even as `undefined`. */
  readonly argumentsNamed: boolean;
}

export interface TemporalReviewsDependencies {
  readonly scope: string;
  readonly client: Pick<Client, 'workflow'>;
  /** Whether `runId` has the shape of a Run ID the driver issues. */
  readonly ownsRun: (runId: string) => boolean;
  /** The Run of a run ID the driver issued, in this Bureau, or `undefined`. */
  readonly run: (runId: string) => Promise<TemporalReviewRun | undefined>;
  /**
   * The driver's own `review`, which checks the owner, the review policy and the outcome, deciding
   * as `routed.decider`, the caller `bureau.reviews.resolve` names, which the Run records.
   */
  readonly decide: (
    reference: AgentExecutionReference,
    owner: string,
    routed: RoutedDecision,
    command: ReviewCommand,
  ) => ReturnType<NonNullable<AgentExecutionDriver['review']>>;
  /**
   * How long the listing waits for each Run to be described and to answer its Query, in
   * milliseconds, before it leaves that Run out; 5 seconds when left out.
   */
  readonly listTimeoutMilliseconds?: number;
}

/** How long the listing waits for each Run by default. */
const LIST_TIMEOUT_MILLISECONDS = 5_000;

/** The session Workflow types, whose Runs hold reviews. */
const SESSION_TYPES = [
  sessionWorkflowName,
  contextSessionWorkflowName,
  goalAttemptWorkflowName,
  childSessionWorkflowName,
]
  .map((name) => `'${name}'`)
  .join(', ');

/** The visibility query that lists every running session Run of the namespace. */
const pendingReviewsQuery = `WorkflowType IN (${SESSION_TYPES}) AND ExecutionStatus = 'Running'`;

/** A review ID's Run ID: the part before `/review` or `/approval/<call ID>`. */
function runIdOf(reviewId: string): string | undefined {
  const slash = reviewId.indexOf('/');
  if (slash <= 0) return undefined;
  const rest = reviewId.slice(slash);
  return rest === '/review' || (rest.startsWith('/approval/') && rest.length > '/approval/'.length)
    ? reviewId.slice(0, slash)
    : undefined;
}

/** What a decision on a review no longer pending answers, as Weft's `NOT_FOUND`. */
function notPending(reviewId: string): BureauError {
  return new BureauError(`No pending review with id "${reviewId}"`, 'NOT_FOUND');
}

/** The decision a closed review records, or `undefined` for one no one decided. */
function decisionOf(record: SessionReviewRecord): ReviewCommand['decision'] | undefined {
  switch (record.status) {
    case 'approved':
      return 'approve';
    case 'denied':
      return 'deny';
    case 'rejected':
      return 'reject';
    default:
      return undefined;
  }
}

/**
 * Refuses a decision on a review someone already decided otherwise, as Weft's
 * `refuseLostDecisionOfGoneReview` does: another decision, another decider or another reason
 * loses to the one recorded. `reason` is the reason the Run would record for this decision. A
 * review that expired or ended with its Run records no decision, so nothing conflicts with it.
 */
function refuseLostDecision(
  record: SessionReviewRecord,
  input: ResolveReviewInput,
  reason: string | undefined,
): void {
  const decided = decisionOf(record);
  if (
    decided !== undefined &&
    (decided !== input.decision || record.decidedBy !== input.principal || record.reason !== reason)
  ) {
    throw new ReviewAlreadyResolvedError(`Review with id "${input.id}" is already resolved`);
  }
}

type ReviewOf = PendingReview & ReviewResolutionFields;

/**
 * The review `record` names in `run`, as `bureau.reviews` returns it: Weft's fields, its round
 * (its revision less one), and how it closed. A tool approval past its binding's expiry reads as
 * expired at that expiry before the Run's timer lets it go, as Weft's list leaves it out.
 */
function reviewOf(
  run: TemporalReviewRun,
  agentName: string,
  record: SessionReviewRecord,
): ReviewOf {
  const now = Date.now();
  const lapsed =
    record.status === 'pending' &&
    record.wait.expiresAt !== undefined &&
    record.wait.expiresAt <= now;
  const status = lapsed ? 'expired' : record.status;
  const resolution: ReviewResolutionFields = {
    status,
    ...(lapsed
      ? { resolvedBy: 'system:expiry', resolvedAt: record.wait.expiresAt }
      : {
          ...(record.decidedBy === undefined ? {} : { resolvedBy: record.decidedBy }),
          ...(record.decidedAt === undefined ? {} : { resolvedAt: record.decidedAt }),
          ...(record.reason === undefined ? {} : { resolutionReason: record.reason }),
          // Where it was decided, as the Run recorded it from the decision (COR-3188).
          ...(record.decisionSurface === undefined
            ? {}
            : { decisionSurface: record.decisionSurface }),
        }),
  };
  const common = {
    id: record.wait.reviewId,
    runId: run.reference.run.id,
    sessionId: run.reference.session.id,
    agentName,
    requestedAt: record.requestedAt,
    ageMilliseconds: Math.max(0, now - record.requestedAt),
  };
  if (record.kind === 'tool-approval' && record.approval !== undefined) {
    return {
      ...common,
      ...resolution,
      kind: 'tool-approval',
      approval: record.approval,
      round: record.wait.revision - 1,
    };
  }
  return {
    ...common,
    ...resolution,
    kind: 'human-wait',
    signalName: sessionReviewUpdate,
    prompt: undefined,
  };
}

/**
 * The reviews of a Run from before {@link sessionReviewsQuery}, from its state Query: the review
 * before the first step and each held call, pending only, as requested when the Run started.
 */
async function pendingFromState(run: TemporalReviewRun): Promise<SessionReviews> {
  const state = await run.handle.query<SessionState>(sessionStateQuery);
  const requestedAt = run.description.startTime.getTime();
  const reviews: SessionReviewRecord[] = [];
  if (state.review !== undefined) {
    reviews.push({ kind: 'human-wait', wait: state.review, requestedAt, status: 'pending' });
  }
  let agentName = run.identity.agentName ?? '';
  for (const wait of state.approvals ?? []) {
    const held = await run.handle.query<HeldApprovalQuery | undefined, [string]>(
      sessionHeldApprovalQuery,
      wait.reviewId,
    );
    if (held === undefined) continue;
    agentName = held.agentName;
    reviews.push({
      kind: 'tool-approval',
      wait: held.wait,
      requestedAt,
      status: 'pending',
      approval: held.approval,
    });
  }
  return { agentName, reviews };
}

/** Every review the Run holds or held, from its own Query, or its pending ones before it. */
async function reviewsOf(run: TemporalReviewRun): Promise<SessionReviews> {
  try {
    return await run.handle.query<SessionReviews>(sessionReviewsQuery);
  } catch (error) {
    if (!isQueryNotRegistered(error)) throw error;
    return pendingFromState(run);
  }
}

/** Whether a Query failed because the Run registers no handler for it. */
function isQueryNotRegistered(error: unknown): boolean {
  return error instanceof Error && error.name === 'QueryNotRegisteredError';
}

export function createTemporalReviews(
  dependencies: TemporalReviewsDependencies,
): AgentExecutionReviews {
  const {
    scope,
    client,
    ownsRun,
    run,
    decide,
    listTimeoutMilliseconds = LIST_TIMEOUT_MILLISECONDS,
  } = dependencies;

  /** The Run a review ID names, and the review, read from the Run. */
  async function find(
    reviewId: string,
  ): Promise<
    { run: TemporalReviewRun; review: ReviewOf; record: SessionReviewRecord } | undefined
  > {
    const runId = runIdOf(reviewId);
    if (runId === undefined || !ownsRun(runId)) return undefined;
    const found = await run(runId);
    if (found === undefined) return undefined;
    const { agentName, reviews } = await reviewsOf(found);
    const record = reviews.find((candidate) => candidate.wait.reviewId === reviewId);
    return record === undefined
      ? undefined
      : { run: found, review: reviewOf(found, agentName, record), record };
  }

  return {
    owns: (id) => {
      const runId = runIdOf(id) ?? id;
      return ownsRun(runId);
    },

    async owner(id) {
      const runId = runIdOf(id) ?? id;
      if (!ownsRun(runId)) return undefined;
      const found = await run(runId);
      return found?.identity.principal;
    },

    /**
     * Every pending review of this Bureau's running session Runs: visibility lists the Runs, and
     * each Run says which reviews it holds. Each Run is described and asked under a client deadline
     * of its own, `listTimeoutMilliseconds` from when it is asked, since a Query no Worker answers
     * waits for one: a Run that misses its deadline or whose Query fails lists none, so it never
     * holds up the rest. A Run visibility does not list yet is left out until it does.
     */
    async list() {
      const listed: string[] = [];
      for await (const info of client.workflow.list({ query: pendingReviewsQuery })) {
        const identity = sessionIdentityOf(info);
        if (identity?.scope !== scope) continue;
        listed.push(`${info.workflowId}@${info.runId}`);
      }
      const pending = await Promise.all(
        listed.map(async (runId) => {
          try {
            return await client.workflow.withDeadline(
              Date.now() + listTimeoutMilliseconds,
              async () => {
                const found = await run(runId);
                if (found === undefined) return [];
                const { agentName, reviews } = await reviewsOf(found);
                return reviews
                  .map((record) => reviewOf(found, agentName, record))
                  .filter((review) => review.status === 'pending');
              },
            );
          } catch {
            return [];
          }
        }),
      );
      return pending.flat();
    },

    async get(id) {
      const found = await find(id);
      return found?.review;
    },

    /**
     * Decides a review as the driver's `review` does, as the review's owner, under a decision ID
     * of its own: Weft's `resolve` names none, so a repeat is a new decision, which the Run answers
     * as Weft answers a decision on a review already decided.
     */
    async resolve(caller: ResolveReviewInput): Promise<ResolveReviewResult> {
      // The caller's input, as it is now: nothing below reads the caller's object after an await.
      let shown: unknown;
      try {
        shown =
          caller.arguments === undefined
            ? undefined
            : (JSON.parse(JSON.stringify(caller.arguments)) as unknown);
      } catch {
        throw new BureauError('A review decision’s arguments must be JSON', 'BAD_REQUEST');
      }
      const input: ResolveReviewInput = {
        ...caller,
        ...(shown === undefined ? {} : { arguments: shown }),
      };
      if (typeof input.principal !== 'string' || input.principal.trim() === '') {
        throw new BureauError(
          'A review decision names the principal who decides it',
          'BAD_REQUEST',
        );
      }
      if (input.decision === 'reject' && (input.reason ?? '').trim() === '') {
        throw new BureauError('reject requires a reason', 'BAD_REQUEST');
      }
      // Weft's `assertDecisionFitsInput`: a grant is what approving a tool gives, so `remember`
      // fits nothing else, and this is refused before the review is found.
      const refuseRemember = () => {
        throw new BureauError(
          'remember applies to approving a tool approval, and to nothing else',
          'BAD_REQUEST',
        );
      };
      if (input.remember === true && input.decision !== 'approve') refuseRemember();
      const found = await find(input.id);
      if (found === undefined) throw notPending(input.id);
      const { review, record } = found;
      // The review before a Run's first step starts the Run or ends it, so it takes an approve or
      // a deny and nothing else: no answer, no reject and no note. It is a human wait, which Weft
      // never lets remember a grant.
      const preStart = review.kind === 'human-wait';
      /** The reason the Run records for this decision, which the review before it takes none of. */
      const reason = preStart ? undefined : input.reason;
      if (review.status !== 'pending') {
        // Weft's resolve on a review already decided: the same decision, by the same decider,
        // finds none pending, and any other loses to the one recorded.
        refuseLostDecision(record, input, reason);
        throw notPending(input.id);
      }
      if (preStart && input.remember === true) refuseRemember();
      if (preStart && (input.payload !== undefined || input.decision === 'reject')) {
        throw new BureauError(
          'The review before a Run’s first step takes an approve or a deny, and no answer',
          'BAD_REQUEST',
        );
      }
      // A human wait has no rounds, so it is always at round 0, as Weft's
      // `assertExpectedReviewRound` reads it.
      if (preStart && input.round !== undefined && input.round !== 0) {
        throw new ReviewRoundChangedError(
          `Review "${input.id}" is at round 0, not the round ${input.round} you read; read it again before deciding`,
        );
      }
      // A caller that names no round decides the round the Run holds, unless a review policy
      // matches, which the driver asks before anything is decided: it refuses a decision that
      // names no round, as Weft's `policyForDecision` does.
      const revision = input.round === undefined ? record.wait.revision : input.round + 1;
      const command: ReviewCommand = {
        id: randomUUID(),
        reviewId: input.id,
        revision,
        decision: input.decision,
        ...(reason === undefined ? {} : { reason }),
        ...(input.arguments === undefined
          ? {}
          : { arguments: input.arguments as NonNullable<ReviewCommand['arguments']> }),
        ...(input.reviewer === undefined ? {} : { reviewer: input.reviewer }),
        // Where the person decided, for a tool approval only, as Weft keeps it (COR-3188).
        ...decisionSurfaceField(decisionSurfaceOf(review, input)),
      };
      const outcome = await decide(
        found.run.reference,
        found.run.identity.principal,
        {
          decider: input.principal,
          roundNamed: input.round !== undefined,
          remember: input.remember === true,
          argumentsNamed: Object.hasOwn(input, 'arguments'),
        },
        command,
      );
      /**
       * Refuses as Weft refuses a decision on a review another decision settled while this one was
       * on its way, read again from the Run.
       */
      const refuseIfLost = async () => {
        const now = await find(input.id).catch(() => undefined);
        if (now !== undefined && now.review.status !== 'pending') {
          refuseLostDecision(now.record, input, reason);
        }
      };
      if (outcome.status === 'admitted' || outcome.status === 'replayed') {
        return {
          id: input.id,
          kind: review.kind,
          decision: input.decision,
          ...(outcome.superseded === true ? { superseded: true } : {}),
          ...(input.decision === 'reject' && input.reason !== undefined
            ? { feedback: input.reason }
            : {}),
          ...(input.remember === true ? { remembered: false } : {}),
        };
      }
      if (outcome.status === 'conflict') {
        const message = outcome.message;
        if (message === undefined) {
          throw new ReviewAlreadyResolvedError(`Review with id "${input.id}" is already resolved`);
        }
        if (message.includes(' is at round ')) throw new ReviewRoundChangedError(message);
        throw new BureauError(message, 'CONFLICT');
      }
      if (
        outcome.status === 'closed' ||
        outcome.status === 'review-mismatch' ||
        outcome.status === 'not-found'
      ) {
        await refuseIfLost();
        throw notPending(input.id);
      }
      if (outcome.status === 'unsupported' || outcome.status === 'unverified') {
        throw new BureauError('The Run does not take this decision', 'UNSUPPORTED_CAPABILITY');
      }
      throw new BureauError(
        `The decision on review "${input.id}" may or may not have reached its Run; read the review again`,
        'STORAGE_UNAVAILABLE',
      );
    },
  };
}
