import { decisionSurfaceOf } from '../approval-decision-metadata.ts';
import type {
  BureauReviews,
  PendingReview,
  ResolveReviewInput,
  ReviewResolutionFields,
  ReviewStatus,
} from '../bureau-types/reviews.ts';
import type { EngineAuditEntry } from '../tasks/engine-tasks.ts';
import type { AgentExecutionReviews } from '../weft-execution-driver.ts';

/** What `bureau.reviews` writes beside an engine's decisions (COR-3188). */
export interface EngineReviewsOptions {
  /** Writes the audit entry of a decision the engine took. */
  readonly audit?: (entry: EngineAuditEntry) => Promise<void>;
  /** Reports a decision the engine took on a review it could not read back to audit. */
  readonly unaudited?: (reviewId: string) => void;
}

/**
 * The audit entry Weft writes for a decision on `review` (`buildReviewDecisionAuditRecord`): its
 * type names the review's kind and how it was decided, and it is written as the decider.
 */
function decisionAuditEntry(
  review: PendingReview,
  input: ResolveReviewInput,
  owner: string | undefined,
  decided: (PendingReview & { readonly decisionSurface?: unknown }) | undefined,
): EngineAuditEntry {
  const suffix =
    input.decision === 'approve' ? 'approved' : input.decision === 'reject' ? 'rejected' : 'denied';
  // A closed review names the surface its Run recorded; a decision the Run took for a later
  // round, or one it cannot be read back for, names the caller's, for a tool approval only.
  const surface =
    decided !== undefined && decided.status !== 'pending'
      ? decided.decisionSurface
      : decisionSurfaceOf(review, input);
  // The review before a Run's first step records no reason, as the Run records none for it.
  const reason = review.kind === 'human-wait' ? undefined : input.reason;
  return {
    runId: review.runId,
    type: `review.${review.kind}.${suffix}`,
    detail: {
      review,
      decision: input.decision,
      ...(reason === undefined ? {} : { reason }),
      ...(owner === undefined ? {} : { owner }),
      ...(surface === 'chat' || surface === 'reviews' ? { decisionSurface: surface } : {}),
    },
    principal: input.principal,
    // A retried decision the Run answers `replayed` is the same fact: one entry for its round.
    dedupeKey: `review.decided:${review.id}:${review.kind === 'tool-approval' ? review.round : 0}`,
  };
}

/** The status a review closes with for each decision. */
const DECIDED_STATUS: Readonly<Record<ResolveReviewInput['decision'], ReviewStatus>> = {
  approve: 'approved',
  deny: 'denied',
  reject: 'rejected',
};

/** A closed review as it was asked: pending, without how it closed. */
function askedOf(closed: PendingReview & ReviewResolutionFields): PendingReview {
  const {
    status: _status,
    resolvedBy: _resolvedBy,
    resolvedAt: _resolvedAt,
    resolutionReason: _resolutionReason,
    answerDigest: _answerDigest,
    secretRefs: _secretRefs,
    decisionSurface: _decisionSurface,
    ...asked
  } = closed;
  return { ...asked, status: 'pending' };
}

/**
 * `bureau.reviews` on a Bureau whose execution engine holds the reviews of its own runs
 * (COR-3184): a review ID the engine claims is read and decided by the engine, and never reaches
 * Weft; every other ID is Weft's, as before. `list()` stays Weft's and synchronous; `listPending`
 * adds the engine's pending reviews after Weft's. A decision the engine took writes Weft's audit
 * entry for it, as the decider, once the engine answered (COR-3188). Like `bureau.reviews` on Weft,
 * nothing here authorizes a caller.
 */
export function routeEngineReviews(
  weft: BureauReviews,
  engine: AgentExecutionReviews | undefined,
  options: EngineReviewsOptions = {},
): BureauReviews {
  if (engine === undefined) return weft;
  const owned = (id: string) => engine.owns(id);
  const { audit } = options;
  /**
   * Writes the entry of a decision the engine closed the review with, read again from the engine,
   * when it is `input`'s own: the same decision, by the same decider, with the same reason. The
   * entry's dedupe key makes it the one the first call wrote, or the one it lost.
   */
  async function auditRetriedDecision(input: ResolveReviewInput): Promise<void> {
    if (audit === undefined) return;
    const closed = await engine?.get(input.id).catch(() => undefined);
    if (
      closed === undefined ||
      closed.status !== DECIDED_STATUS[input.decision] ||
      closed.resolvedBy !== input.principal ||
      closed.resolutionReason !== (closed.kind === 'human-wait' ? undefined : input.reason)
    ) {
      return;
    }
    const owner = await engine?.owner(input.id).catch(() => undefined);
    await audit(decisionAuditEntry(askedOf(closed), input, owner, closed));
  }
  return {
    ...weft,
    // A remembered grant is a Weft chat's; an engine's run keeps none (COR-3184).
    mayRemember: async (review) => (owned(review.id) ? false : weft.mayRemember(review)),
    listPending: async () => {
      const [fromWeft, fromEngine] = await Promise.all([weft.listPending(), engine.list()]);
      return [...fromWeft, ...fromEngine];
    },
    get: (id) => (owned(id) ? engine.get(id) : weft.get(id)),
    resolve: async (caller) => {
      if (!owned(caller.id)) return weft.resolve(caller);
      if (audit === undefined) return engine.resolve(caller);
      // The caller's input, as it is now: nothing below reads the caller's object after an await,
      // and the engine decides with the arguments the caller named when it called.
      const input: ResolveReviewInput = {
        ...caller,
        ...(caller.arguments === undefined ? {} : { arguments: structuredClone(caller.arguments) }),
      };
      // The review as it was asked, which the audit entry names, as Weft's does. A read that
      // fails leaves the decision to the engine, which reads the review itself.
      const asked = await engine.get(input.id).catch(() => undefined);
      let result: Awaited<ReturnType<BureauReviews['resolve']>>;
      try {
        result = await engine.resolve(input);
      } catch (error) {
        // A retry of a decision the engine took already is answered as Weft answers it, and
        // writes the entry the first call may have lost after the engine committed.
        await auditRetriedDecision(input);
        throw error;
      }
      // The decision stands whatever these reads find: the entry then names what it can.
      const [owner, decided] = await Promise.all([
        engine.owner(input.id).catch(() => undefined),
        engine.get(input.id).catch(() => undefined),
      ]);
      const review = asked ?? decided;
      if (review === undefined) options.unaudited?.(input.id);
      else await audit(decisionAuditEntry(review, input, owner, decided));
      return result;
    },
  };
}
