/**
 * `bureau.reviews.*`: the review queue as catalog operations.
 *
 * Three operations over `Bureau.reviews.list`, `Bureau.reviews.get`, and
 * `Bureau.reviews.resolve`, served by `createBureauHandler` over JSON-RPC HTTP.
 *
 * Each is declared `authenticated`, because a review belongs to its run's owner
 * (the decision document's "the requester") and the owner needs no scope to
 * reach it. A principal sees and acts on the reviews of its own runs only, unless
 * it holds the operator scope: `bureau.reviews:read` covers list and get,
 * `bureau.reviews:resolve` covers resolve, and neither implies the other. A list
 * leaves out other owners' reviews, and a get or resolve of another owner's
 * review answers exactly as a missing id does, before anything is resolved, so a
 * denial writes no audit entry.
 *
 * The wire shape is an allowlisted projection of {@link PendingReview}, not the
 * review itself: a tool approval's signed `approvalToken` and binding stay in the
 * Bureau, because resolving a review goes through its id and the Bureau holds the
 * token. A reviewer sees what it needs to decide (the tool, its arguments, and
 * the reason it paused) and nothing that would let it act outside `resolve`.
 *
 * A review whose run another Bureau process holds (COR-1579) is listed, read and
 * resolved here as well: the list adds the human waits it derives from durable
 * state for every running agent run, and get and resolve reach them through the
 * Bureau's own derivation by id.
 *
 * ## One list for the inbox and its Done tab (COR-1828)
 *
 * `bureau.reviews.list` takes `status: 'pending' | 'resolved'` (default `pending`),
 * `resolvedAfter` (resolved only), `limit` and `pageToken`, and merges two sources into
 * one ordered list: the Bureau's own reviews (`source: 'bureau'`, a tool approval or a human
 * wait) and, for a caller holding the Weft scope `reviews:read`, the durable engine's workflow
 * reviews (`source: 'engine'`, `kind: 'engine-review'`; its `completed` is this list's `resolved`).
 * A caller without that scope sees Bureau items only. Pending items run oldest request first
 * (`requestedAt` ascending); resolved ones, most recent decision first (`resolution.decidedAt`
 * descending); ties break on source (`bureau` first), then id. A page token is a position in that
 * order, bound to the filters it was issued for: under other filters it is `InvalidParams`.
 * An engine review keeps its engine words: `status` is `pending` or `completed`, and
 * `resolution.decision` is `approved`, `rejected` or `needs-changes`, which Bureau's `approve`,
 * `deny` and `reject` do not stand for.
 *
 * @module bureau-reviews-operations
 */

import { type RegistryAgnosticEngine } from '@lostgradient/weft';
import { defineOperation, type OperationFault, type Principal } from '@lostgradient/backchannel';
import { z } from 'zod';

import { reviewReceiptOf } from '../tasks/respond-to-task.ts';

import { bureauFaultOf } from './bureau-fault-policy.ts';
import {
  ApprovalOutcomeNotWrittenError,
  ReviewAlreadyResolvedError,
  ReviewAnswerInvalidError,
  ReviewRoundChangedError,
} from '../bureau-errors.ts';
import { type ApprovalAccess, isApproval } from '../approval-authority.ts';
import { canceledReason } from '../canceled-approvals.ts';
import { canonicalJson } from '../canonical-json.ts';
import { ANONYMOUS_LOCAL_OWNER } from '../owner-of-record.ts';
import { recordedStarter, type RunStarter, startedByField } from '../run-starter.ts';
import type { Bureau, BureauInternals } from '../bureau-types/facade.ts';
import type {
  PendingReview,
  PendingToolApprovalReview,
  ResolvedReview,
  ReviewResolutionFields,
  BureauReviews,
  ChildReviewOrigin,
  WorkflowReviewOrigin,
  ReviewPolicy,
} from '../bureau-types/reviews.ts';
import type { BureauScope } from './bureau-scopes.ts';
import {
  mayUseCrossOwnerScope,
  type BureauOwnershipHost,
  ownerOfPrincipal,
} from './owner-predicate.ts';
import { shownTime } from '../display-clock.ts';
import { snapshotOf } from '../resolved-review-record.ts';
import type { ReviewContinuation } from './review-continuation.ts';
import { authorizeWorkspaceOperation } from './workspace-authorization.ts';
import { hostPanelUriOfCall } from './host-panel-operations.ts';

/** What the reviews operations read from the handler's `host`. */
export type BureauReviewsOperationHost = {
  readonly reviewPolicy?: ReviewPolicy;
  readonly reviewedProvenance?: (
    review: PendingToolApprovalReview,
  ) => Promise<import('../reviewed-provenance').ReviewedProvenanceState>;
  /**
   * COR-2016: continues a chat once a resolve applies the last pending tool approval of one of its
   * runs, as the chat's own resume does (`review-continuation.ts`).
   */
  readonly reviewContinuation: ReviewContinuation;
  readonly reviews: Pick<BureauReviews, 'list' | 'get' | 'resolve'> &
    Partial<Pick<BureauReviews, 'mayRemember'>> &
    /**
     * COR-1579: what the list reads to add the parks of runs another process holds. A host that
     * provides neither lists this process's reviews alone.
     */
    Partial<Pick<BureauReviews, 'pendingOf' | 'listResolved'> & Pick<Bureau, 'durableEngine'>> &
    /**
     * COR-3184: what the list reads to add the reviews of the runs the Bureau's execution engine
     * holds, such as Temporal's. A host that provides none lists the Bureau's own reviews alone.
     */
    Partial<Pick<BureauReviews, 'listPending'>>;
  /**
   * `BureauOptions.displayClock`, when the Bureau has one (COR-3319). `reviews` gives its pending
   * reviews on it, so the engine's pending ones, listed among them by time, are put on it too.
   */
  readonly displayClock?: Bureau['displayClock'];
  /** Who reads and answers approvals, for a Bureau with `BureauOptions.approvalAuthority`. */
  readonly approvals?: BureauInternals['approvals'];
  /** How a run began, which a review of one a person did not begin carries as `caller`. */
  readonly runStarter?: BureauInternals['runStarter'];
  /** The name the A2A caller whose task a run belongs to gave itself, which `caller` says. */
  readonly remoteCallerNameOf?: (runId: string) => Promise<string | undefined>;
  /** The A2A task a run belongs to, which `caller` says a review is of. */
  readonly a2aTaskOf?: (runId: string) => Promise<string | undefined>;
  /** What `bureau.reviews.get` answers of an approval whose deadline passed with nobody deciding it. */
  readonly lapsedApprovalOf?: BureauInternals['lapsedApprovalOf'];
  /** Whether a run is a chat's, which `caller` says. */
  readonly isChatRun?: (runId: string) => Promise<boolean>;
  /** What the workspace's directory says of an owner, whose name a decided review is shown with. */
  readonly resolveWorkspaceOwner?: (
    owner: string,
  ) => Promise<{ readonly displayName?: string | undefined } | undefined>;
} & BureauOwnershipHost;

/** How many running agent runs one `engine.list` page reads. */
const RUNNING_RUNS_PAGE_SIZE = 100;

/**
 * The pending reviews of this process, merged by id with the human waits derived for every running
 * agent run in the durable store, so a park another process holds is listed too. A parked run
 * stays `running`. This process's own entry wins over a derived one with the same id.
 */
async function pendingReviewsOfEveryProcess(
  reviews: BureauReviewsOperationHost['reviews'],
): Promise<PendingReview[]> {
  const merged = await pendingWeftReviews(reviews);
  if (reviews.listPending === undefined) return merged;
  // COR-3184: then the reviews of the runs the execution engine holds. A review `list` returned is
  // the Bureau's own, which the merge above already kept or, once no longer pending, left out.
  const seen = new Set([...merged, ...reviews.list()].map((review) => review.id));
  for (const review of await reviews.listPending()) {
    if (seen.has(review.id)) continue;
    seen.add(review.id);
    merged.push(review);
  }
  return merged;
}

/** The Bureau's own pending reviews, this process's and those derived from the durable store. */
async function pendingWeftReviews(
  reviews: BureauReviewsOperationHost['reviews'],
): Promise<PendingReview[]> {
  const listed = reviews.list();
  const engine = reviews.durableEngine?.();
  const derive = reviews.pendingOf;
  if (engine === undefined || derive === undefined) return listed;
  const refreshed = await Promise.all(
    listed.map(async (review) => {
      if (review.kind !== 'tool-approval' || review.approval.approvalBinding === undefined)
        return review;
      const current = await reviews.get(review.id);
      return current?.status === 'pending' ? current : undefined;
    }),
  );
  const local = refreshed.filter((review): review is PendingReview => review !== undefined);
  const merged = [...local];
  const seen = new Set(local.map((review) => review.id));
  // Paged by what each page reports, not by the size asked for, which the engine may cap.
  let offset = 0;
  for (;;) {
    const page = await engine.list({
      type: 'agentRun',
      limit: RUNNING_RUNS_PAGE_SIZE,
      offset,
    });
    const derived = await Promise.all(page.items.map((run) => derive(run.id)));
    for (const review of derived.flat()) {
      if (seen.has(review.id)) continue;
      seen.add(review.id);
      merged.push(review);
    }
    offset += page.items.length;
    if (page.items.length === 0 || offset >= page.total) return merged;
  }
}

/**
 * COR-2292: where a person decided a tool approval. Display provenance: it confers no privilege and
 * is not part of a decision's identity.
 */
const decisionSurfaceSchema = z.enum(['chat', 'reviews']);

const reviewStatusSchema = z.enum([
  'pending',
  'approved',
  'denied',
  'rejected',
  'expired',
  'revoked',
  'canceled',
  'superseded',
]);

/**
 * How a review left the queue, once it has: who closed it and when, and, for a decision, what was
 * decided. The note and what the Bureau kept of an approved answer ride along. An answer is never
 * here: `answerDigest` is a digest over its reference form, and `secretRefs` names the references
 * its secret fields were stored under (COR-1920), never a secret's value.
 */
const bureauResolutionSchema = z.object({
  /** Absent when the Bureau closed the review itself (an expiry, a revocation, a cancellation). */
  decision: z.enum(['approve', 'deny', 'reject']).optional(),
  /** The principal that decided, or the `system:*` principal that closed the review. */
  decidedBy: z.string(),
  /** The name the workspace's directory gives who decided, as the review is read; absent without one. */
  decidedByName: z.string().optional(),
  /** Epoch milliseconds the review was closed. */
  decidedAt: z.number(),
  reason: z.string().optional(),
  /** A human wait's approved answer: SHA-256 of its canonical JSON with secret fields as `{ secretRef }`. */
  answerDigest: z.string().optional(),
  secretRefs: z.array(z.string()).optional(),
  /**
   * COR-2292: where a tool approval was decided, `chat` or `reviews`, when its decision recorded
   * it. Absent when the surface is unknown, as it is for every decision recorded before the field.
   */
  decisionSurface: decisionSurfaceSchema.optional(),
});

const reviewCommonFields = {
  /** Where the review comes from; every review of the Bureau's own says `bureau`. */
  source: z.literal('bureau'),
  id: z.string().min(1),
  runId: z.string(),
  agentName: z.string().optional(),
  /** Epoch milliseconds the review was requested. */
  requestedAt: z.number(),
  /** Milliseconds between `requestedAt` and the moment the review was read. */
  /** For a resolved review, the milliseconds between `requestedAt` and the decision. */
  ageMilliseconds: z.number(),
  status: reviewStatusSchema,
  resolvedBy: z.string().optional(),
  resolvedAt: z.number().optional(),
  /** Present once the review has left the queue. */
  resolution: bureauResolutionSchema.optional(),
  /**
   * Present when an API key or an A2A caller began the review's run, itself or through a goal, a
   * schedule or a workflow it made, and when the run took text from an API key; absent for any other
   * run a person began.
   */
  caller: z
    .object({
      /**
       * The name the A2A caller gave itself when it began the run's task, which another run may have
       * continued since. It is the caller's own claim. Absent when it gave none, and for a chat's run.
       */
      name: z.string().optional(),
      /** Present when the run is a chat's. Whether the caller may read that chat is the chat's to say. */
      chat: z.literal(true).optional(),
      /**
       * Present when the run belongs to an A2A task: once the review is settled its agent continues,
       * and is given what was decided and not the note.
       */
      task: z.literal(true).optional(),
      /**
       * The latest decision on the same call, by its tool and arguments, that the same A2A task
       * asked for earlier: this review is a new request, and not that one again. Present only while
       * the review waits.
       */
      earlierDecision: z
        .object({
          decision: z.enum(['approve', 'deny', 'reject']),
          /** Epoch milliseconds it was made. */
          decidedAt: z.number(),
        })
        .optional(),
    })
    .optional(),
};

const operationSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('command'),
    command: z.string(),
    filesTouched: z.array(z.string()).optional(),
  }),
  z.object({ kind: z.literal('file-write'), filesTouched: z.array(z.string()) }),
  z.object({
    kind: z.literal('patch'),
    diff: z.string(),
    filesTouched: z.array(z.string()).optional(),
  }),
  z.object({ kind: z.literal('other'), filesTouched: z.array(z.string()).optional() }),
]);

/**
 * The action a tool call asks to take, as a reviewer sees it. Each member lists
 * the fields that say what will happen, to what, and why; the action's environment,
 * sandbox, idempotency key, snapshot id, policy version, and argument preview are
 * not among them (the arguments are already on the approval itself).
 */
const toolActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('input'), message: z.string().optional() }),
  z.object({
    type: z.literal('approval'),
    message: z.string().optional(),
    risk: z.enum(['low', 'medium', 'high']),
    operation: operationSchema,
    /** ISO timestamp after which the approval can no longer be given. */
    expiresAt: z.string().optional(),
    /** COR-2438: whether the operation cannot be undone, as the tool declared it. Absent when it said nothing. */
    irreversible: z.boolean().optional(),
    /** COR-2438: what approving does, in one sentence, as the tool declared it. */
    consequence: z.string().optional(),
    /** COR-2438: why the agent wants to take the action, as the tool declared it. */
    why: z.string().optional(),
  }),
]);

const toolApprovalReviewSchema = z.object({
  ...reviewCommonFields,
  sessionId: z.string(),
  kind: z.literal('tool-approval'),
  /**
   * How many times the approval was superseded: 0 until a resolution is gated
   * again, then incremented each time. The review keeps its id across rounds, so
   * the round is what tells one supersession's resolution from the next.
   */
  round: z.number().int().min(0),
  effect: z
    .object({
      kind: z.literal('refund'),
      refundId: z.string(),
      orderId: z.string(),
      cents: z.number().int().positive(),
      currency: z.literal('USD'),
      status: z.enum([
        'admitted',
        'submitting',
        'provider-pending',
        'succeeded',
        'failed',
        'needs-reconciliation',
      ]),
    })
    .optional(),
  approval: z.object({
    callId: z.string(),
    toolName: z.string(),
    arguments: z.unknown(),
    reason: z.string().optional(),
    /** What the tool is asking to do, reduced to what a reviewer needs to judge it. */
    action: toolActionSchema,
    /** Which policy tier paused the call; drives the inbox's danger badge. */
    policyPauseTier: z.enum(['capability', 'registry', 'tool']).optional(),
    mayRemember: z.boolean().optional(),
  }),
});

const humanWaitReviewSchema = z.object({
  ...reviewCommonFields,
  /** Absent for the park of a run that has no session; its `runId` addresses it. */
  sessionId: z.string().optional(),
  kind: z.literal('human-wait'),
  signalName: z.string(),
  prompt: z.string().optional(),
  /**
   * COR-2426: what the agent wrote beside its question in the step that asked it, kept with the
   * park; absent when it kept none.
   */
  said: z.string().optional(),
  /**
   * The JSON Schema (2020-12) the answer must satisfy, when the question has one: the model's
   * per-call `answerSchema`, else the author's per-signal one. It carries the `x-` keywords that
   * choose the control (`x-labels`, `x-allowOther`, `x-kind`, `x-secret`, `x-asset`). Absent, any
   * answer is taken. `bureau.reviews.resolve` checks an `answer` against it.
   */
  inputSchema: z.record(z.string(), z.unknown()).optional(),
  /**
   * COR-2009 — the workflow step that asks, for the review of a workflow file's `await-signal`
   * step written with `"review": true` (the builder's "Wait for a person"); absent for an agent's
   * question. `runId` is then the workflow's instance, and the decision is delivered on
   * `signalName`.
   */
  workflow: z
    .object({
      /** The workflow's identifier. */
      id: z.string(),
      /** The workflow's title, when its file gives one. */
      title: z.string().optional(),
      /** The step's position in the file, counted from 1. */
      step: z.number().int().min(1),
      /** The step's title, when it has one. */
      stepTitle: z.string().optional(),
    })
    .optional(),
  /**
   * The child run that asks, for the approval a child run that is not an Operative agent (Codex,
   * for one) puts to a person; absent for every other human wait. `runId` is then the parent run
   * whose tool call started the child, and `signalName` is `child-approval`. Approving or denying
   * answers the child directly. A native request may offer a session permission in `rememberScope`.
   */
  child: z
    .object({
      /** The child's own run id. */
      childRunId: z.string(),
      /** The protocol the child speaks, such as `codex`. */
      protocol: z.string(),
      /** What the child asks to do. */
      action: z.enum(['command', 'file-change']),
      /** The command the child asks to run, when it names one. */
      command: z.string().optional(),
      /** The directory the command runs in, when the child names one. */
      cwd: z.string().optional(),
      /**
       * File changes supplied for the same native approval request. `movePath` is where a file moves
       * to, when the change moves it; `kind` says that a file is new or goes away; the `diff` may be
       * cut.
       */
      changes: z
        .array(
          z.object({
            path: z.string(),
            diff: z.string(),
            movePath: z.string().optional(),
            kind: z.enum(['add', 'delete']).optional(),
          }),
        )
        .optional(),
      /** Number of files described by the original approval request. */
      fileCount: z.number().int().nonnegative().optional(),
      /** Present when every file is inside `cwd` once links are followed. */
      insideFolder: z.literal(true).optional(),
      /** Present when it can change a folder of the host's own, or nobody can tell: asked each time. */
      hostFolder: z.union([z.literal(true), z.literal('unknown')]).optional(),
      /** A folder the child also asks to write to from now on. */
      grantRoot: z.string().optional(),
      /** The permission offered for the rest of the native session. */
      rememberScope: z
        .discriminatedUnion('kind', [
          z.object({ kind: z.literal('command'), program: z.string() }),
          z.object({ kind: z.literal('file-change') }),
        ])
        .optional(),
      /** Why the child asks, in its own words, when it says. */
      reason: z.string().optional(),
    })
    .optional(),
});

/**
 * A human review request of a durable workflow, as the engine keeps it (`ctx.waitForReview`), listed
 * beside the Bureau's own reviews (COR-1828). Its words are the engine's: `status` is `pending` or
 * `completed`, and a decision is `approved`, `rejected` or `needs-changes`. Its `id` is the engine's
 * review key and `runId` the workflow it belongs to. Resolving one is the engine's operation
 * (`weft.reviews.decide`), not `bureau.reviews.resolve`.
 */
const engineReviewSchema = z.object({
  source: z.literal('engine'),
  kind: z.literal('engine-review'),
  id: z.string(),
  /** The workflow the review belongs to. */
  runId: z.string(),
  /** Epoch milliseconds the review was requested. */
  requestedAt: z.number(),
  /** Milliseconds between `requestedAt` and the moment the review was read. */
  ageMilliseconds: z.number(),
  status: z.enum(['pending', 'completed']),
  reviewType: z.string(),
  reviewers: z.array(z.string()),
  allowPartial: z.boolean(),
  /** What the reviewer is asked to judge; whatever the workflow put there. */
  artifact: z.unknown().optional(),
  /**
   * COR-2426: the workflow the review belongs to, by its name (the engine's workflow type, such as
   * `release-notes`), read from the engine as the list is read; absent when the engine no longer
   * holds the workflow.
   */
  workflowName: z.string().optional(),
  /** COR-2426: the step of the workflow that asked, as its author named it; absent when none was given. */
  step: z.string().optional(),
  /** COR-2426: what the workflow's author says to the reviewer above the artifact; absent when none was given. */
  message: z.string().optional(),
  /** Present when an API key or an A2A caller began the workflow's run, as on a Bureau review. */
  caller: z.object({}).optional(),
  resolution: z
    .object({
      decision: z.enum(['approved', 'rejected', 'needs-changes']),
      decidedBy: z.string(),
      /** The name the workspace's directory gives who decided, as on a Bureau review. */
      decidedByName: z.string().optional(),
      decidedAt: z.number(),
      reason: z.string().optional(),
    })
    .optional(),
});

/** One review of the Bureau's own as it crosses the wire. */
export const bureauReviewSchema = z.discriminatedUnion('kind', [
  toolApprovalReviewSchema,
  humanWaitReviewSchema,
]);

export type BureauReview = z.infer<typeof bureauReviewSchema>;

type BureauReviewInput = z.input<typeof bureauReviewSchema>;

/** One item of `bureau.reviews.list`: a Bureau review, or a workflow review of the engine. */
export const listedReviewSchema = z.discriminatedUnion('kind', [
  toolApprovalReviewSchema,
  humanWaitReviewSchema,
  engineReviewSchema,
]);

export type ListedReview = z.infer<typeof listedReviewSchema>;

type ToolAction = PendingToolApprovalReview['approval']['action'];

function projectOperation(
  operation: Extract<ToolAction, { type: 'approval' }>['operation'],
): z.input<typeof operationSchema> {
  const files =
    operation.filesTouched === undefined ? {} : { filesTouched: operation.filesTouched };
  switch (operation.kind) {
    case 'command':
      return { kind: 'command', command: operation.command, ...files };
    case 'file-write':
      return { kind: 'file-write', filesTouched: operation.filesTouched };
    case 'patch':
      return { kind: 'patch', diff: operation.diff, ...files };
    case 'other':
      return { kind: 'other', ...files };
  }
}

/**
 * COR-2280 — the instant a tool approval stops being answerable, as an ISO timestamp: the earlier of
 * the action's own `expiresAt` and the signed binding's `expiresAt` (epoch milliseconds), each only
 * when it is a valid, representable instant. Bureau enforces both, so the effective window ends at
 * whichever comes first. The action's time is valid when `Date.parse` reads it as a finite instant
 * and the binding's when `new Date(value).getTime()` is finite (NaN, Infinity and anything past the
 * `Date` range are not); a negative binding time is a deadline already past. The winner is written
 * as `new Date(instant).toISOString()`, so an action-only deadline loses its original spelling.
 * `undefined` when neither is valid, which never extends anything: Bureau's enforcement does not
 * read this value.
 */
export function effectiveApprovalExpiry(
  actionExpiresAt: string | undefined,
  bindingExpiresAt: unknown,
): string | undefined {
  const action = actionExpiresAt === undefined ? Number.NaN : Date.parse(actionExpiresAt);
  const binding =
    typeof bindingExpiresAt === 'number' ? new Date(bindingExpiresAt).getTime() : Number.NaN;
  const valid = [action, binding].filter((instant) => Number.isFinite(instant));
  if (valid.length === 0) return undefined;
  return new Date(Math.min(...valid)).toISOString();
}

/**
 * Build the wire action field by field, so a field added to `ToolAction` stays off the wire. An
 * approval's `expiresAt` is its effective deadline ({@link effectiveApprovalExpiry}), which counts
 * the signed binding's without putting the binding on the wire.
 */
function projectAction(
  action: ToolAction,
  bindingExpiresAt: unknown,
): z.input<typeof toolActionSchema> {
  const message = action.message === undefined ? {} : { message: action.message };
  if (action.type === 'input') return { type: 'input', ...message };
  const expiresAt = effectiveApprovalExpiry(action.expiresAt, bindingExpiresAt);
  return {
    type: 'approval',
    ...message,
    risk: action.risk,
    operation: projectOperation(action.operation),
    ...(expiresAt === undefined ? {} : { expiresAt }),
    // What a reviewer needs to judge the action (COR-2438), each only when the tool declared it.
    ...(action.irreversible === undefined ? {} : { irreversible: action.irreversible }),
    ...(action.consequence === undefined ? {} : { consequence: action.consequence }),
    ...(action.why === undefined ? {} : { why: action.why }),
  };
}

const DECISION_OF_STATUS = new Map<string, 'approve' | 'deny' | 'reject'>([
  ['approved', 'approve'],
  ['denied', 'deny'],
  ['rejected', 'reject'],
]);

/**
 * How a review that has left the queue was closed, when the Bureau knows who closed it and when.
 * A decision names what was decided; an expiry, a revocation or a cancellation names the
 * `system:*` principal and no decision.
 */
function projectResolution(review: PendingReview & ReviewResolutionFields): {
  resolution?: z.input<typeof bureauResolutionSchema>;
} {
  if (
    review.status === 'pending' ||
    review.resolvedBy === undefined ||
    review.resolvedAt === undefined
  ) {
    return {};
  }
  const decision = DECISION_OF_STATUS.get(review.status);
  return {
    resolution: {
      ...(decision === undefined ? {} : { decision }),
      decidedBy: review.resolvedBy,
      decidedAt: review.resolvedAt,
      ...(review.resolutionReason === undefined ? {} : { reason: review.resolutionReason }),
      ...(review.answerDigest === undefined ? {} : { answerDigest: review.answerDigest }),
      ...(review.secretRefs === undefined ? {} : { secretRefs: [...review.secretRefs] }),
      ...(decision === undefined || review.decisionSurface === undefined
        ? {}
        : { decisionSurface: review.decisionSurface }),
    },
  };
}

/**
 * Project a review onto its wire shape. The projection is an allowlist, so a
 * field added to {@link PendingReview} later reaches no client until it is added
 * here on purpose.
 */
export function projectReview(
  review: PendingReview & ReviewResolutionFields,
): z.input<typeof bureauReviewSchema> {
  const common = {
    source: 'bureau' as const,
    id: review.id,
    runId: review.runId,
    ...(review.agentName === undefined ? {} : { agentName: review.agentName }),
    requestedAt: review.requestedAt,
    ageMilliseconds: review.ageMilliseconds,
    status: review.status,
    ...(review.resolvedBy === undefined ? {} : { resolvedBy: review.resolvedBy }),
    ...(review.resolvedAt === undefined ? {} : { resolvedAt: review.resolvedAt }),
    ...projectResolution(review),
  };
  if (review.kind === 'tool-approval') {
    return {
      ...common,
      sessionId: review.sessionId,
      kind: 'tool-approval',
      round: review.round ?? 0,
      approval: {
        callId: review.approval.callId,
        toolName: review.approval.toolName,
        arguments: review.approval.arguments,
        ...(review.approval.reason === undefined ? {} : { reason: review.approval.reason }),
        action: projectAction(review.approval.action, review.approval.approvalBinding?.expiresAt),
        ...(review.approval.policyPauseTier === undefined
          ? {}
          : { policyPauseTier: review.approval.policyPauseTier }),
      },
    };
  }
  return {
    ...common,
    ...(review.sessionId === undefined ? {} : { sessionId: review.sessionId }),
    kind: 'human-wait',
    signalName: review.signalName,
    ...(review.prompt === undefined ? {} : { prompt: review.prompt }),
    ...(review.said === undefined ? {} : { said: review.said }),
    ...(review.inputSchema === undefined ? {} : { inputSchema: review.inputSchema }),
    ...(review.workflow === undefined ? {} : { workflow: projectWorkflowOrigin(review.workflow) }),
    ...(review.child === undefined ? {} : { child: projectChildOrigin(review.child) }),
  };
}

/** The child run a child approval review was asked by, as the wire carries it. */
function projectChildOrigin(origin: ChildReviewOrigin): {
  childRunId: string;
  protocol: string;
  action: 'command' | 'file-change';
  command?: string;
  cwd?: string;
  changes?: NonNullable<ChildReviewOrigin['changes']>[number][];
  fileCount?: number;
  insideFolder?: true;
  hostFolder?: true | 'unknown';
  grantRoot?: string;
  reason?: string;
  rememberScope?: NonNullable<ChildReviewOrigin['rememberScope']>;
} {
  return {
    childRunId: origin.childRunId,
    protocol: origin.protocol,
    action: origin.action,
    ...(origin.command === undefined ? {} : { command: origin.command }),
    ...(origin.cwd === undefined ? {} : { cwd: origin.cwd }),
    ...(origin.changes === undefined ? {} : { changes: [...origin.changes] }),
    ...(origin.fileCount === undefined ? {} : { fileCount: origin.fileCount }),
    ...(origin.insideFolder === undefined ? {} : { insideFolder: origin.insideFolder }),
    ...(origin.hostFolder === undefined ? {} : { hostFolder: origin.hostFolder }),
    ...(origin.grantRoot === undefined ? {} : { grantRoot: origin.grantRoot }),
    ...(origin.rememberScope === undefined ? {} : { rememberScope: origin.rememberScope }),
    ...(origin.reason === undefined ? {} : { reason: origin.reason }),
  };
}

/** The workflow step a workflow review was asked by, as the wire carries it. */
function projectWorkflowOrigin(origin: WorkflowReviewOrigin): {
  id: string;
  title?: string;
  step: number;
  stepTitle?: string;
} {
  return {
    id: origin.id,
    ...(origin.title === undefined ? {} : { title: origin.title }),
    step: origin.step,
    ...(origin.stepTitle === undefined ? {} : { stepTitle: origin.stepTitle }),
  };
}

/**
 * The receipt states `bureau.reviews.resolve` can answer with, from the decision
 * document's receipt table:
 *
 * - `applied`: the decision took effect. This covers a landed `reject` too; the
 *   response's `decision` says which of approve, deny, or reject it was.
 * - `rejected`: the command was refused at admission and nothing was applied. v1
 *   reports a refusal as a fault, so no response carries it today; the state is
 *   reserved so a client that models the table does not break when it appears.
 * - `superseded`: the approval was re-gated, so the review stays pending under a
 *   replacement approval and the tool did not run.
 */
export const reviewReceiptSchema = z.enum(['applied', 'rejected', 'superseded']);

export type ReviewReceipt = z.infer<typeof reviewReceiptSchema>;

const transports = {
  http: false,
  jsonRpcHttp: true,
  jsonRpcWebSocket: false,
  jsonRpcStdio: false,
} as const;

/** The token a client branches on to tell a decision whose outcome was not written from a lost race. */
export const APPROVAL_OUTCOME_NOT_WRITTEN = 'APPROVAL_OUTCOME_NOT_WRITTEN';

/** The token a client branches on to tell a review that moved to another round from a lost race. */
export const REVIEW_ROUND_CHANGED = 'REVIEW_ROUND_CHANGED';

/**
 * COR-2426: the token a client branches on to tell a review that was already resolved, by another
 * resolver or because the agent moved on, from any other lost race: it is no longer waiting.
 */
export const REVIEW_ALREADY_RESOLVED = 'REVIEW_ALREADY_RESOLVED';

/** A payload key that is not declared is `InvalidParams`, so a client cannot name a `principal`. */
const unknownKeyPolicy = { http: 'reject', jsonRpc: 'reject' } as const;

function reviewNotFound(identifier: string): OperationFault {
  return {
    code: 'NotFound',
    message: `No review with id "${identifier}"`,
    data: { resource: 'review', identifier },
  };
}

/**
 * Translate a Bureau error into the catalog fault a client branches on: the refusals only a review
 * has, then {@link bureauFault} for the rest. Anything that is not a `BureauError` is left to the
 * pipeline, which masks it as an internal failure. `resource` names what a `NOT_FOUND` is about
 * (`review` unless the caller holds a task's wait).
 */
export function reviewFault(error: unknown, identifier: string, resource = 'review'): unknown {
  // An answer that does not fit its question's schema: `InvalidParams`, one issue per field, with
  // each path rooted at the request's `answer` so it reads like any other invalid parameter.
  if (error instanceof ReviewAnswerInvalidError) {
    return {
      code: 'InvalidParams',
      message: error.message,
      data: {
        issues: error.issues.map((issue) => ({
          path: ['answer', ...issue.path],
          message: issue.message,
          code: issue.code,
        })),
      },
      remediation:
        "Correct the answer so it fits the question's schema, as each issue names, and send it again.",
    } satisfies OperationFault;
  }
  // A caller without the authentic resolution still gets the exact warning classifier and must
  // read again; the Reviews operation returns an applied receipt when the resolution is available.
  if (error instanceof ApprovalOutcomeNotWrittenError) {
    return {
      code: 'Conflict',
      message: error.message,
      data: { reason: APPROVAL_OUTCOME_NOT_WRITTEN },
      remediation:
        'The decision took effect, so do not send it again; read the conversation to see its outcome.',
    } satisfies OperationFault;
  }
  // The review was replaced under the same id by another resolver's supersession, so the round
  // the caller read is gone and nothing took effect: it reads the review again.
  if (error instanceof ReviewRoundChangedError) {
    return {
      code: 'Conflict',
      message: error.message,
      data: { reason: REVIEW_ROUND_CHANGED },
      remediation: 'Read the review again to see its new round, then decide on that round.',
    } satisfies OperationFault;
  }
  // COR-2426: the review was already resolved with another decision, so nothing took effect and it
  // is no longer waiting: a client says so in its place.
  if (error instanceof ReviewAlreadyResolvedError) {
    return {
      code: 'Conflict',
      message: error.message,
      data: { reason: REVIEW_ALREADY_RESOLVED },
      remediation:
        'The review is already resolved and no longer waiting; read it to see the decision.',
    } satisfies OperationFault;
  }
  // A review has no `InvalidParams` of its own beyond the answer: the other refusals about a
  // request, a capability or a rate answer `Unprocessable` with the message as the reason.
  return bureauFaultOf(error, {
    notFound: { resource, identifier },
    answers: ['CONFLICT'],
    forms: {
      BAD_REQUEST: 'unprocessable',
      NOT_CONFIGURED: 'unprocessable',
      RATE_LIMITED: 'unprocessable',
      UNSUPPORTED_CAPABILITY: 'unprocessable',
    },
  });
}

/** Whether `principal` may act on the review of `runId`: its run's owner, or the operator scope. */
async function mayAccessReview(
  host: BureauReviewsOperationHost,
  principal: Parameters<BureauOwnershipHost['ownership']['mayAccess']>[0]['principal'],
  runId: string,
  operatorScope: BureauScope,
): Promise<boolean> {
  // The operator scope needs no owner lookup, and a lookup that finds nothing
  // (a deleted run) leaves only the scope.
  const resourceOwner = mayUseCrossOwnerScope(principal, operatorScope)
    ? undefined
    : await host.ownership.runOwner(runId);
  return host.ownership.mayAccess({ principal, resourceOwner, operatorScope });
}

/**
 * What `BureauOptions.approvalAuthority` lets `principal` do with a review: `owner` when the
 * review's owner and the operator scopes decide, which is every question, and every approval of a
 * Bureau without the option.
 */
async function approvalAccessOf(
  host: BureauReviewsOperationHost,
  principal: Principal,
  review: PendingReview & ReviewResolutionFields,
  /** The owner a decided review's record names, which outlives the run's own record. */
  recordedOwner?: string,
): Promise<ApprovalAccess> {
  if (host.approvals === undefined || !isApproval(review)) return 'owner';
  if (review.status === 'pending') return host.approvals.access(review.runId, principal);
  return host.approvals.access(review.runId, principal, {
    owner: recordedOwner ?? (await host.ownership.runOwner(review.runId)) ?? ANONYMOUS_LOCAL_OWNER,
    agentName: review.agentName,
    startedBy: review.startedBy ?? (await host.runStarter?.(review.runId)),
  });
}

/**
 * Whether `principal` reads `review`. An approval nobody may answer is read once it is decided, by
 * the person who decided it.
 */
async function mayReadReview(
  host: BureauReviewsOperationHost,
  principal: Principal,
  review: PendingReview & ReviewResolutionFields,
  recordedOwner?: string,
): Promise<boolean> {
  const access = await approvalAccessOf(host, principal, review, recordedOwner);
  if (access === 'accepted') return true;
  if (access === 'refused') return false;
  if (access === 'closed') {
    return (
      review.status !== 'pending' &&
      principal.method !== 'api-key' &&
      review.resolvedBy !== undefined &&
      review.resolvedBy === ownerOfPrincipal(principal)
    );
  }
  const owned =
    recordedOwner === undefined
      ? await mayAccessReview(host, principal, review.runId, 'bureau.reviews:read')
      : host.ownership.mayAccess({
          principal,
          resourceOwner: recordedOwner,
          operatorScope: 'bureau.reviews:read',
        });
  return owned || (await mayAccessReviewedOtherOwner(host, review));
}

/** How the run of a pending review began; `undefined` when a person began it, or it cannot be read. */
async function starterOfPending(
  host: BureauReviewsOperationHost,
  review: Pick<PendingReview, 'runId'>,
): Promise<RunStarter | undefined> {
  try {
    return await host.runStarter?.(review.runId);
  } catch {
    return undefined;
  }
}

/** Whether a review's run is a chat's, as its decision kept it or else as the run's record says. */
async function isOfChatRun(
  host: BureauReviewsOperationHost,
  review: PendingReview & ReviewResolutionFields,
): Promise<boolean> {
  if (review.inChat === true) return true;
  try {
    return (await host.isChatRun?.(review.runId)) === true;
  } catch {
    return false;
  }
}

/** Whether the review policy, and the provenance of a reviewed call, let `principal` read `review`. */
export async function mayReadPolicy(
  host: {
    readonly reviewPolicy?: ReviewPolicy | undefined;
    readonly reviewedProvenance?: BureauReviewsOperationHost['reviewedProvenance'] | undefined;
  },
  principal: Principal,
  review: PendingReview,
): Promise<boolean> {
  const policy = host.reviewPolicy;
  if (review.kind === 'tool-approval' && host.reviewedProvenance !== undefined) {
    const provenance = await host.reviewedProvenance(review);
    if (provenance === 'unresolved') return false;
    if (provenance === 'verified' && (!policy || !policy.matches(review))) return false;
  }
  return (
    policy === undefined || !policy.matches(review) || (await policy.mayRead(review, principal))
  );
}

async function mayAccessReviewedOtherOwner(
  host: BureauReviewsOperationHost,
  review: PendingReview,
): Promise<boolean> {
  return (
    review.kind === 'tool-approval' &&
    host.reviewPolicy?.matches(review) === true &&
    host.reviewPolicy.mayAccessOtherOwner?.(review) === true &&
    host.reviewedProvenance !== undefined &&
    (await host.reviewedProvenance(review)) === 'verified'
  );
}

/** The reviews people decided, read at most once, and only when something asks. */
function decidedReviews(host: BureauReviewsOperationHost): () => Promise<ResolvedReview[]> {
  let read: Promise<ResolvedReview[]> | undefined;
  return () => (read ??= Promise.resolve(host.reviews.listResolved?.() ?? []));
}

/**
 * What a review says of the A2A task that goes on once it is decided; nothing for a run of none, or
 * for a child's approval, whose answer goes back to the child.
 */
async function taskFieldsOf(
  host: BureauReviewsOperationHost,
  review: PendingReview & ReviewResolutionFields,
  decided: () => Promise<ResolvedReview[]>,
): Promise<Pick<NonNullable<BureauReviewInput['caller']>, 'task' | 'earlierDecision'>> {
  if (review.kind !== 'tool-approval') return {};
  const task = review.a2aTask ?? (await host.a2aTaskOf?.(review.runId).catch(() => undefined));
  if (task === undefined) return {};
  if (review.status !== 'pending') return { task: true };
  const { toolName, arguments: given } = review.approval;
  const call = canonicalJson(given);
  const latestFirst = await decided();
  const earlier = latestFirst.find(
    (record) =>
      record.a2aTask === task &&
      record.review.kind === 'tool-approval' &&
      record.review.id !== review.id &&
      record.review.approval.toolName === toolName &&
      canonicalJson(record.review.approval.arguments) === call,
  );
  return earlier === undefined
    ? { task: true }
    : {
        task: true,
        earlierDecision: { decision: earlier.decision, decidedAt: earlier.decidedAt },
      };
}

async function projectAuthorizedReview(
  host: BureauReviewsOperationHost,
  review: PendingReview & ReviewResolutionFields,
  startedBy: RunStarter | undefined,
  decided: () => Promise<ResolvedReview[]>,
): Promise<BureauReviewInput> {
  const projected = projectReview(review);
  if (startedBy !== undefined) {
    if (await isOfChatRun(host, review)) projected.caller = { chat: true };
    else {
      // A name that cannot be read leaves the review as one of a caller that gave none.
      const name = await host.remoteCallerNameOf?.(review.runId).catch(() => undefined);
      projected.caller = {
        ...(name === undefined ? {} : { name }),
        ...(await taskFieldsOf(host, review, decided)),
      };
    }
  }
  // A run an API key began keeps no permission past the call it asks about.
  if (
    projected.kind === 'human-wait' &&
    projected.child?.rememberScope !== undefined &&
    (await host.approvals?.isKeyRun(review.runId)) === true
  ) {
    delete projected.child.rememberScope;
  }
  const policy = host.reviewPolicy;
  if (review.kind === 'tool-approval' && projected.kind === 'tool-approval') {
    const protectedReview = policy?.matches(review) ?? false;
    const mayRemember =
      !protectedReview &&
      review.status === 'pending' &&
      (await host.reviews.mayRemember?.(review)) === true;
    projected.approval.mayRemember = mayRemember;
  }
  if (
    review.kind !== 'tool-approval' ||
    projected.kind !== 'tool-approval' ||
    policy === undefined ||
    !policy.matches(review)
  )
    return projected;
  if (policy.publicArguments !== undefined) {
    projected.approval.arguments = policy.publicArguments(review);
    delete projected.approval.reason;
    const action = projected.approval.action;
    projected.approval.action =
      action.type === 'approval'
        ? {
            type: 'approval',
            risk: action.risk,
            operation: { kind: 'other' },
            ...(action.expiresAt === undefined ? {} : { expiresAt: action.expiresAt }),
          }
        : { type: 'input' };
  }
  const effect = await policy.effect(review);
  return effect === undefined
    ? projected
    : { ...projected, effect: effect as z.input<typeof toolApprovalReviewSchema>['effect'] };
}

/** Adds to each decision in `reviews` the name of who made it, each looked up once, and answers them. */
async function withDeciderNames<Review extends z.input<typeof listedReviewSchema>>(
  host: BureauReviewsOperationHost,
  reviews: readonly Review[],
): Promise<Review[]> {
  const names = new Map<string, Promise<string | undefined>>();
  for (const { resolution } of reviews) {
    if (resolution?.decision === undefined || names.has(resolution.decidedBy)) continue;
    const { decidedBy } = resolution;
    names.set(
      decidedBy,
      Promise.resolve(host.resolveWorkspaceOwner?.(decidedBy)).then((found) => found?.displayName),
    );
  }
  for (const { resolution } of reviews) {
    const name = resolution === undefined ? undefined : await names.get(resolution.decidedBy);
    if (resolution !== undefined && name !== undefined) resolution.decidedByName = name;
  }
  return [...reviews];
}

async function authorizedResolvedReview(
  host: BureauReviewsOperationHost,
  principal: Principal,
  record: ResolvedReview,
): Promise<(PendingReview & ReviewResolutionFields) | undefined> {
  const retained = reviewOfResolved(record);
  if (await mayReadPolicy(host, principal, retained)) return retained;
  if (
    retained.kind !== 'tool-approval' ||
    host.reviewedProvenance === undefined ||
    (await host.reviewedProvenance(retained)) !== 'unresolved'
  )
    return undefined;
  const signed = await host.reviews.get(retained.id);
  const { ageMilliseconds: _retainedAge, ...retainedSnapshot } = snapshotOf(
    record.review,
    record.review.status,
  );
  if (!signed || signed.kind !== 'tool-approval') return undefined;
  const { ageMilliseconds: _signedAge, ...signedSnapshot } = snapshotOf(signed, signed.status);
  if (
    JSON.stringify(signedSnapshot) !== JSON.stringify(retainedSnapshot) ||
    (await host.reviewedProvenance(signed)) !== 'verified' ||
    !(await mayReadPolicy(host, principal, signed))
  )
    return undefined;
  return { ...signed, ...retained, approval: signed.approval };
}

const DEFAULT_PAGE_LIMIT = 50;

const reviewsListInput = z
  .object({
    status: z
      .enum(['pending', 'resolved'])
      .optional()
      .describe(
        'Which reviews to list: `pending` (the default) or `resolved`, the ones a person has decided, which is what a Done tab shows.',
      ),
    resolvedAfter: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'With `status: "resolved"`: only the reviews decided at or after this instant, in epoch milliseconds.',
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe('The most reviews to return in one page, from 1 to 100. Defaults to 50.'),
    pageToken: z
      .string()
      .min(1)
      .optional()
      .describe(
        'The `nextPageToken` of the previous page, to continue that listing. An opaque position, valid only with the `status` and `resolvedAfter` it was issued for.',
      ),
  })
  .refine((input) => input.resolvedAfter === undefined || input.status === 'resolved', {
    message: '`resolvedAfter` applies to `status: "resolved"`',
    path: ['resolvedAfter'],
  });

const reviewsListOutput = z.object({
  reviews: z.array(listedReviewSchema),
  /** `null` when no review remains after this page. */
  nextPageToken: z.string().min(1).nullable(),
  /**
   * COR-2426: how many reviews the whole listing holds for this caller and these filters, on every
   * page alike, so a count can be said beyond the reviews read so far (`Done 13` with 25 loaded).
   */
  total: z.number().int().min(0),
});

/** Where an item sits in the merged order: the time it is ordered by, its source, then its id. */
type ListPosition = {
  readonly at: number;
  readonly source: 'bureau' | 'engine';
  readonly id: string;
};

type ListEntry = ListPosition & { readonly item: z.input<typeof listedReviewSchema> };

const SOURCE_RANK = { bureau: 0, engine: 1 } as const;

/** Whether `a` comes before `b`: pending oldest request first, resolved latest decision first. */
function comesBefore(status: 'pending' | 'resolved', a: ListPosition, b: ListPosition): boolean {
  if (a.at !== b.at) return status === 'pending' ? a.at < b.at : a.at > b.at;
  if (a.source !== b.source) return SOURCE_RANK[a.source] < SOURCE_RANK[b.source];
  return a.id < b.id;
}

/** The filters a page token is bound to. */
function listFilterKey(input: { status?: string | undefined; resolvedAfter?: number | undefined }) {
  return `${input.status ?? 'pending'}|${String(input.resolvedAfter ?? '')}`;
}

function encodePageToken(filters: string, position: ListPosition): string {
  return Buffer.from(JSON.stringify({ v: 1, filters, ...position })).toString('base64url');
}

function invalidPageToken(message: string, code: string): OperationFault {
  return {
    code: 'InvalidParams',
    message,
    data: { issues: [{ path: ['pageToken'], message, code }] },
  };
}

/** The position a token holds; a token that is not ours, or that another filter issued, is `InvalidParams`. */
function decodePageToken(token: string, filters: string): ListPosition {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
  } catch {
    throw invalidPageToken('The page token is not one this list issued', 'page-token-malformed');
  }
  const held =
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  if (
    held['v'] !== 1 ||
    typeof held['filters'] !== 'string' ||
    typeof held['at'] !== 'number' ||
    (held['source'] !== 'bureau' && held['source'] !== 'engine') ||
    typeof held['id'] !== 'string'
  ) {
    throw invalidPageToken('The page token is not one this list issued', 'page-token-malformed');
  }
  if (held['filters'] !== filters) {
    throw invalidPageToken(
      'The page token was issued for other filters than this request names',
      'page-token-filters-changed',
    );
  }
  return { at: held['at'], source: held['source'], id: held['id'] };
}

/** An engine review as the list shows it. */
export function projectEngineReview(
  entry: Awaited<ReturnType<RegistryAgnosticEngine['listReviews']>>[number],
  now: number,
  workflow: {
    readonly name?: string | undefined;
    readonly startedBy?: RunStarter | undefined;
  } = {},
): z.input<typeof engineReviewSchema> {
  return {
    source: 'engine',
    kind: 'engine-review',
    id: entry.reviewId,
    runId: entry.workflowId,
    requestedAt: entry.createdAt,
    ageMilliseconds:
      entry.status === 'completed' ? entry.timestamp - entry.createdAt : now - entry.createdAt,
    status: entry.status,
    reviewType: entry.reviewType,
    reviewers: [...entry.reviewers],
    allowPartial: entry.allowPartial,
    artifact: entry.artifact,
    // COR-2426: who asks and what the author says, as the stored request keeps them.
    ...(workflow.name === undefined ? {} : { workflowName: workflow.name }),
    ...(entry.step === undefined ? {} : { step: entry.step }),
    ...(entry.message === undefined ? {} : { message: entry.message }),
    ...(workflow.startedBy === undefined ? {} : { caller: {} }),
    ...(entry.status === 'completed'
      ? {
          resolution: {
            decision: entry.decision,
            decidedBy: entry.reviewer,
            decidedAt: entry.timestamp,
            ...(entry.feedback === undefined ? {} : { reason: entry.feedback }),
          },
        }
      : {}),
  };
}

/** The resolved record, read as {@link BureauReviews.get} reads a closed review. */
function reviewOfResolved(resolved: ResolvedReview): PendingReview & ReviewResolutionFields {
  return {
    ...resolved.review,
    // The time the review waited for its decision, not the time since it was asked.
    ageMilliseconds: Math.max(0, resolved.decidedAt - resolved.review.requestedAt),
    resolvedBy: resolved.decidedBy,
    resolvedAt: resolved.decidedAt,
    ...(resolved.reason === undefined ? {} : { resolutionReason: resolved.reason }),
    ...(resolved.answerDigest === undefined ? {} : { answerDigest: resolved.answerDigest }),
    ...(resolved.secretRefs === undefined ? {} : { secretRefs: resolved.secretRefs }),
    ...(resolved.decisionSurface === undefined
      ? {}
      : { decisionSurface: resolved.decisionSurface }),
    ...startedByField(resolved.startedBy),
    ...(resolved.inChat === true ? { inChat: true } : {}),
    ...(resolved.a2aTask === undefined ? {} : { a2aTask: resolved.a2aTask }),
  };
}

export const reviewsListOperation = defineOperation<
  typeof reviewsListInput,
  typeof reviewsListOutput,
  BureauReviewsOperationHost
>({
  name: 'bureau.reviews.list',
  behavior: {
    kind: 'read',
    pagination: {
      items: 'reviews',
      cursorInput: 'pageToken',
      nextCursor: 'nextPageToken',
      total: 'total',
      cursorFilters: ['status', 'resolvedAfter'],
      itemKey: ['source', 'id'],
    },
  },
  authorize: authorizeWorkspaceOperation('bureau.reviews.list'),
  mcpExposable: true,
  summary: 'List the reviews that are waiting for a decision, or that have been decided',
  description:
    'Returns the reviews of the caller’s own runs, which is what an inbox shows; a caller holding `bureau.reviews:read` sees every owner’s. `status` is `pending` (the default: oldest request first, by `requestedAt`) or `resolved` (the reviews a person decided, latest decision first, by `resolution.decidedAt`, optionally only those decided at or after `resolvedAfter`); each item carries `source`, `bureau` for a tool approval or a question the Bureau holds, and `engine` for a workflow review of the durable engine (`kind: "engine-review"`), which only a caller holding the Weft scope `reviews:read` is shown. Ties break on source, then id. Pages with `limit` (1 to 100, default 50) and `pageToken`; `nextPageToken` is `null` when no review remains, and `total` is how many reviews the whole listing holds for the caller and these filters, the same on every page (COR-2426). A token is an opaque position in that order, valid only with the `status` and `resolvedAfter` it was issued for; any other token is `InvalidParams`. A resolved review is kept until `retention.audit` retires it, and carries `resolution` (who decided, what, and when); a secret answer appears only as its reference, never its value. A review that expired, was revoked or was canceled has no decision and is not listed as resolved; `bureau.reviews.get` still reads it.',
  destructive: false,
  tags: ['Reviews'],
  inputSchema: reviewsListInput,
  outputSchema: reviewsListOutput,
  producibleFaults: ['InvalidParams'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const status = input.status ?? 'pending';
    const filters = listFilterKey(input);
    const after =
      input.pageToken === undefined ? undefined : decodePageToken(input.pageToken, filters);
    const entries: ListEntry[] = [];
    // COR-2426: every review the caller is shown for these filters, before the page token and the
    // limit narrow it, so the total is the same on every page.
    let total = 0;
    const include = (entry: ListEntry): void => {
      total += 1;
      if (after === undefined || comesBefore(status, after, entry)) entries.push(entry);
    };

    if (status === 'pending') {
      const pending = await pendingReviewsOfEveryProcess(host.reviews);
      const decided = decidedReviews(host);
      const visible = await Promise.all(
        pending.map(async (review) =>
          (await mayReadReview(host, principal, review)) &&
          (await mayReadPolicy(host, principal, review))
            ? review
            : undefined,
        ),
      );
      for (const review of visible) {
        if (review === undefined) continue;
        include({
          at: review.requestedAt,
          source: 'bureau',
          id: review.id,
          item: await projectAuthorizedReview(
            host,
            review,
            await starterOfPending(host, review),
            decided,
          ),
        });
      }
    } else {
      const resolved =
        (await host.reviews.listResolved?.(
          input.resolvedAfter === undefined ? {} : { resolvedAfter: input.resolvedAfter },
        )) ?? [];
      for (const record of resolved) {
        // The owner of record, kept with the record, decides: the run may be gone by now.
        const authorized = await authorizedResolvedReview(host, principal, record);
        if (!authorized || !(await mayReadReview(host, principal, authorized, record.owner)))
          continue;
        include({
          at: record.decidedAt,
          source: 'bureau',
          id: record.review.id,
          item: await projectAuthorizedReview(
            host,
            authorized,
            host.approvals === undefined
              ? record.startedBy
              : recordedStarter(record.startedBy, record.owner),
            async () => resolved,
          ),
        });
      }
    }

    // The engine's reviews, only for a caller the engine's own list would serve.
    const engine = host.reviews.durableEngine?.();
    if (
      engine !== undefined &&
      typeof engine.listReviews === 'function' &&
      principal.method !== 'unauthenticated' &&
      principal.workspace === undefined &&
      principal.hasScope('reviews:read')
    ) {
      const now = host.displayClock?.now() ?? Date.now();
      const held = await engine.listReviews({
        status: status === 'pending' ? 'pending' : 'completed',
      });
      const listed =
        status === 'pending' && host.displayClock !== undefined
          ? held.map((entry) => ({
              ...entry,
              createdAt: shownTime(entry.createdAt, host.displayClock),
            }))
          : held;
      // COR-2426: each workflow's name, and how it began, read once per workflow; a workflow the
      // engine does not hold, or that cannot be read, is listed without them.
      const workflows = new Map<string, Parameters<typeof projectEngineReview>[2]>();
      for (const entry of listed) {
        if (workflows.has(entry.workflowId)) continue;
        let name: string | undefined;
        try {
          const workflow =
            typeof engine.get === 'function' ? await engine.get(entry.workflowId) : undefined;
          name = workflow?.type;
        } catch {
          name = undefined;
        }
        const startedBy = await starterOfPending(host, { runId: entry.workflowId });
        workflows.set(entry.workflowId, { name, startedBy });
      }
      for (const entry of listed) {
        const decidedAt = entry.status === 'completed' ? entry.timestamp : undefined;
        if (
          decidedAt !== undefined &&
          input.resolvedAfter !== undefined &&
          decidedAt < input.resolvedAfter
        ) {
          continue;
        }
        include({
          at: decidedAt ?? entry.createdAt,
          source: 'engine',
          id: entry.reviewId,
          item: projectEngineReview(entry, now, workflows.get(entry.workflowId)),
        });
      }
    }

    entries.sort((a, b) => (comesBefore(status, a, b) ? -1 : comesBefore(status, b, a) ? 1 : 0));
    const limit = input.limit ?? DEFAULT_PAGE_LIMIT;
    const page = entries.slice(0, limit);
    const last = page.at(-1);
    return {
      reviews: await withDeciderNames(
        host,
        page.map((entry) => entry.item),
      ),
      nextPageToken:
        entries.length > limit && last !== undefined
          ? encodePageToken(filters, { at: last.at, source: last.source, id: last.id })
          : null,
      total,
    };
  },
});

/**
 * The review `id` as `bureau.reviews.get` answers it. An approval nobody decided reads as expired
 * from its deadline, before the maintenance pass that records it; whatever is recorded comes first,
 * apart from the end of an earlier round of the same approval.
 */
async function readReview(
  host: BureauReviewsOperationHost,
  id: string,
): Promise<(PendingReview & ReviewResolutionFields) | undefined> {
  const kept = await host.reviews.get(id);
  if (kept !== undefined && kept.status !== 'superseded') return kept;
  return (await host.lapsedApprovalOf?.(id)) ?? kept;
}

export const reviewsGetOperation = defineOperation<
  z.ZodObject<{ id: z.ZodString }>,
  typeof bureauReviewSchema,
  BureauReviewsOperationHost
>({
  name: 'bureau.reviews.get',
  behavior: { kind: 'read', key: ['id'] },
  authorize: authorizeWorkspaceOperation('bureau.reviews.get'),
  mcpExposable: true,
  summary: 'Read one review by id',
  description:
    'Returns a review of one of the caller’s own runs, pending or resolved where the Bureau persists resolutions; a caller holding `bureau.reviews:read` reads any owner’s. Another owner’s review answers as a missing id does. An approval that nobody decides by its deadline reads as `expired` from that moment.',
  destructive: false,
  tags: ['Reviews'],
  inputSchema: z.object({
    id: z.string().min(1).describe('The identifier of the review to read.'),
  }),
  outputSchema: bureauReviewSchema,
  producibleFaults: ['InvalidParams', 'NotFound'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const review = await readReview(host, input.id);
    if (
      review === undefined ||
      !(await mayReadReview(host, principal, review)) ||
      !(await mayReadPolicy(host, principal, review))
    ) {
      throw reviewNotFound(input.id);
    }
    const projected = await projectAuthorizedReview(
      host,
      review,
      review.startedBy ?? (await starterOfPending(host, review)),
      decidedReviews(host),
    );
    await withDeciderNames(host, [projected]);
    return projected;
  },
});

const reviewsResolveInput = z
  .object({
    id: z.string().min(1).describe('The identifier of the review to resolve.'),
    decision: z
      .enum(['approve', 'deny', 'reject'])
      .describe('Whether to `approve` the review, `deny` it, or `reject` it with a `reason`.'),
    reason: z.string().optional().describe('Required, and non-blank, for `reject`.'),
    answer: z
      .unknown()
      .optional()
      .describe(
        'Approving a human wait: the answer, delivered as the signal’s payload. When the review carries an `inputSchema` the answer must satisfy it, and is required; a wait with no schema takes any answer. Ignored for `deny` and `reject`, and refused for a tool approval, which takes no answer.',
      ),
    round: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'The `round` of the review the caller read. A re-gated tool approval keeps its id and advances its round; when this is given and the review is no longer at it, nothing is decided and the answer is a `Conflict`. A human wait is always at round 0. Omitted, the call is not fenced.',
      ),
    remember: z
      .boolean()
      .optional()
      .describe(
        'Approving a tool approval: also allow its tool for the rest of this chat (`Allow for the rest of this chat`). Refused with `Unprocessable` for a human wait and for a `deny` or `reject`.',
      ),
    decisionSurface: decisionSurfaceSchema
      .optional()
      .describe(
        'A tool approval: where the person decided, `chat` or `reviews`, recorded with the decision as display provenance. It grants nothing and is not part of the decision’s identity: the first decision committed keeps its surface, or its absence, and a repeat of that decision from another surface changes neither. Omitted, the surface is unknown. Refused with `Unprocessable` for a human wait.',
      ),
  })
  // COR-1920: a field the operation does not define is refused, not dropped.
  .strict()
  .refine((input) => input.decision !== 'reject' || (input.reason ?? '').trim() !== '', {
    message: 'reject requires a reason',
    path: ['reason'],
  })
  .refine((input) => input.remember !== true || input.decision === 'approve', {
    message: 'remember applies to approving a tool approval',
    path: ['remember'],
  });

const reviewsResolveOutput = z.object({
  id: z.string(),
  kind: z.enum(['tool-approval', 'human-wait']),
  decision: z.enum(['approve', 'deny', 'reject']),
  receipt: reviewReceiptSchema,
  warning: z.literal('APPROVAL_OUTCOME_NOT_WRITTEN').optional(),
  /** `tool-approval` reject only: the reason, for the next run to splice in. */
  feedback: z.string().optional(),
  /**
   * Present when the call asked to `remember`: `true` once the grant was stored with the decision,
   * `false` when it was not (the tool did not run, or the chat is gone).
   */
  remembered: z.boolean().optional(),
  /**
   * COR-2016: present when the call applied the last pending tool approval of a chat's run, which
   * continues the chat: `started` names the run that answers the decisions, and `not-started` says
   * why none could start (the decision took effect all the same).
   */
  continuation: z
    .discriminatedUnion('status', [
      z.object({ status: z.literal('started'), runId: z.string() }),
      z.object({ status: z.literal('not-started'), reason: z.string() }),
    ])
    .optional(),
});

export const reviewsResolveOperation = defineOperation<
  typeof reviewsResolveInput,
  typeof reviewsResolveOutput,
  BureauReviewsOperationHost
>({
  name: 'bureau.reviews.resolve',
  behavior: {
    kind: 'command',
    observedInput: {
      read: 'bureau.reviews.get',
      when: { kind: 'tool-approval', status: 'pending' },
      key: 'id',
      revision: 'round',
    },
    invalidates: ['bureau.reviews.list', 'bureau.reviews.get'],
    conflictReasons: [
      'REVIEW_ROUND_CHANGED',
      'REVIEW_ALREADY_RESOLVED',
      'APPROVAL_OUTCOME_NOT_WRITTEN',
    ],
  },
  conflictReasonTokens: [
    'REVIEW_ROUND_CHANGED',
    'REVIEW_ALREADY_RESOLVED',
    'APPROVAL_OUTCOME_NOT_WRITTEN',
  ],
  authorize: authorizeWorkspaceOperation('bureau.reviews.resolve'),
  mcpExposable: true,
  summary: 'Approve, deny, or reject a pending review',
  description:
    'Resolves a pending review of one of the caller’s own runs as the authenticated caller; the reviewer is never a payload field. A caller holding `bureau.reviews:resolve` resolves any owner’s. `reject` requires a `reason`. The `receipt` is `applied` (including a landed reject, which `decision` reports) or `superseded`. Resolving a review that is already resolved answers `Conflict` when the call asks for a different decision than the one recorded (a resolver that lost), and 404 when it repeats that decision, until command receipts exist; one the caller may not resolve answers 404. `remember: true` on approving a tool approval also allows its tool for the rest of the chat: the next ask for it in that chat that the agent file would make by `on-changes` runs without asking, and no other chat, fork, tool, `always` or `blocked` value, agent-wide always mode or read-only restriction is affected; the response says `remembered`. Resolving a tool approval also writes its outcome into the session’s conversation: the executed result on approve, an error result carrying the reason on deny and reject, each replacing the pending `action_required` result in place, so a run started next on the session answers an up-to-date conversation. The outcome row’s metadata records who decided and when, with the note, the sentence the tool asked with, and the `decisionSurface` the call gave, under `approvalDecision`. A `superseded` receipt writes nothing. A tool approval does not park its run, so once this call decides the last pending review of a chat’s run (approve, deny or reject), it starts the run that answers the decisions, as the chat’s own resume does: one run, owned by the chat’s owner whoever decided, under a command id of the decided run alone, so the chat’s resume of the same reviews, a decision racing it, and a retry all continue with that one run. `continuation` says which run (`started`), or why none could start (`not-started`, the decision having taken effect); it is absent while another review of the run is pending, for a run that is not a chat’s, and for a human wait, whose answer continues its parked run. Approving a human wait takes an `answer`; when the review has an `inputSchema` the answer is checked against it before anything is decided, and one that does not fit answers `InvalidParams` with `data.issues` (`path` rooted at `answer`, `message`, and `code`, the schema keyword that failed) and leaves the review pending. `round` is the round of the review the caller read (`bureau.reviews.get` and `list` return it): a re-gated approval keeps its id and advances its round, so a decision made on round N is refused with a `Conflict` once the review is at another round, before anything is decided, written, or audited. A `Conflict` whose `reason` is `REVIEW_ROUND_CHANGED` means nothing took effect and the review must be read again; `REVIEW_ALREADY_RESOLVED` means the review was already resolved and also requires a fresh read. An applied decision whose outcome row could not be written returns `warning: APPROVAL_OUTCOME_NOT_WRITTEN`. A protected review requires its displayed round and reviewer authority; other reviews retain the existing optional round.',
  destructive: true,
  tags: ['Reviews'],
  inputSchema: reviewsResolveInput,
  outputSchema: reviewsResolveOutput,
  producibleFaults: ['InvalidParams', 'NotFound', 'Conflict', 'Forbidden', 'Unprocessable'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal, transport }) => {
    // The decision is checked before anything is resolved, and a caller who may
    // not resolve this review is told exactly what a caller naming a missing id
    // is told. Resolving writes the audit entry, so a denial writes none.
    const review = await host.reviews.get(input.id);
    if (review === undefined) throw reviewNotFound(input.id);
    const access = await approvalAccessOf(host, principal, review);
    if (access === 'closed' && review.status === 'pending') {
      // Nobody may answer it, so trying to closes the call: the Bureau does that, and refuses.
      try {
        await host.approvals?.assertMayDecide({ id: review.id, reviewer: principal }, review);
      } catch {
        // The refusal below is the one a missing review gets.
      }
    }
    const allowed =
      access === 'accepted' ||
      (access === 'owner' &&
        ((await mayAccessReview(host, principal, review.runId, 'bureau.reviews:resolve')) ||
          (await mayAccessReviewedOtherOwner(host, review))));
    if (!allowed) throw reviewNotFound(input.id);
    if (
      host.reviewPolicy?.matches(review) &&
      !(await host.reviewPolicy.mayDecide(review, principal))
    ) {
      throw reviewNotFound(input.id);
    }
    if (review.kind === 'tool-approval' && review.status === 'canceled') {
      const reason = canceledReason(review.runId, review.id);
      throw reviewFault(new ReviewAlreadyResolvedError(reason), input.id);
    }
    if (
      input.remember === true &&
      ((review.kind !== 'tool-approval' && review.child?.rememberScope === undefined) ||
        (await host.approvals?.isKeyRun(review.runId)) === true)
    ) {
      const fault: OperationFault = {
        code: 'Unprocessable',
        message: 'This review does not offer a remembered approval.',
        data: { reason: 'remember addressed to a human wait' },
      };
      throw fault;
    }
    if (
      input.decisionSurface !== undefined &&
      review.kind !== 'tool-approval' &&
      review.child?.protocol !== 'codex'
    ) {
      const fault: OperationFault = {
        code: 'Unprocessable',
        message: 'Only a tool approval records where it was decided',
        data: { reason: 'decisionSurface addressed to a human wait' },
      };
      throw fault;
    }
    if (input.answer !== undefined && review.kind === 'tool-approval') {
      const fault: OperationFault = {
        code: 'Unprocessable',
        message: 'An answer addresses a human wait; a tool approval takes a decision',
        data: { reason: 'answer addressed to a tool approval' },
      };
      throw fault;
    }
    // The actor on the audit entry is the caller's owner string. The authentication
    // step already refused an anonymous caller with 401; this guards the one way
    // past it, a caller that is authenticated but that the deployment cannot
    // attribute (a credential type v1 does not accept). That is 403, not 401.
    const actor = ownerOfPrincipal(principal);
    if (actor === undefined) {
      const fault: OperationFault = {
        code: 'Forbidden',
        message: 'Resolving a review requires an API-key or local caller',
        data: { reason: 'unsupported credential' },
      };
      throw fault;
    }
    const panelUri = hostPanelUriOfCall();
    try {
      const result = await host.reviews.resolve({
        id: input.id,
        decision: input.decision,
        principal: actor,
        reviewer: principal,
        ...(host.reviewPolicy?.matches(review) === true &&
        principal.method !== 'unauthenticated' &&
        principal.workspace !== undefined
          ? {
              reviewerProvenance: {
                actorId: principal.workspace.actorId,
                workspaceId: principal.workspace.workspaceId,
                transport,
                ...(panelUri === undefined ? {} : { panelUri }),
              },
            }
          : {}),
        ...(input.reason === undefined ? {} : { reason: input.reason }),
        ...(input.round === undefined ? {} : { round: input.round }),
        ...(input.answer === undefined ? {} : { payload: input.answer }),
        ...(input.remember === true ? { remember: true } : {}),
        ...(input.decisionSurface === undefined ? {} : { decisionSurface: input.decisionSurface }),
      });
      // A tool approval does not park its run, so the decision that settles the last of them
      // starts the run that answers them, as the chat's own resume does. Only a decision this call
      // applied does: one that was gated again is still pending, and a repeat changed nothing.
      const continuation =
        review.kind === 'tool-approval' && result.superseded !== true
          ? await host.reviewContinuation(review)
          : undefined;
      return {
        id: result.id,
        kind: result.kind,
        decision: result.decision,
        // A decision an engine's Run superseded carries no tool result, only the flag (COR-3184).
        receipt: result.superseded === true ? 'superseded' : reviewReceiptOf(result.result),
        ...(result.feedback === undefined ? {} : { feedback: result.feedback }),
        ...(result.remembered === undefined ? {} : { remembered: result.remembered }),
        ...(continuation?.status === 'started' || continuation?.status === 'not-started'
          ? { continuation }
          : {}),
      };
    } catch (error) {
      if (error instanceof ApprovalOutcomeNotWrittenError && error.resolution !== undefined) {
        const result = error.resolution;
        return {
          id: result.id,
          kind: result.kind,
          decision: result.decision,
          receipt: reviewReceiptOf(result.result),
          warning: APPROVAL_OUTCOME_NOT_WRITTEN,
          ...(result.feedback === undefined ? {} : { feedback: result.feedback }),
          ...(result.remembered === undefined ? {} : { remembered: result.remembered }),
        };
      }
      throw reviewFault(error, input.id);
    }
  },
});

/** The three reviews operations, in registration order. */
export const bureauReviewsOperations = [
  reviewsListOperation,
  reviewsGetOperation,
  reviewsResolveOperation,
] as const;

/** Extend the deployment's Reviews contracts with explicitly declared public effects. */
export function reviewsOperationsWithEffects(effects: readonly z.ZodObject[]) {
  if (effects.length === 0) return bureauReviewsOperations;
  const kinds = new Set(['refund']);
  for (const effect of effects) {
    const kind = effect.shape['kind'];
    if (!(kind instanceof z.ZodLiteral) || kind.values.size !== 1)
      throw new Error('A review effect requires a single literal kind');
    const [value] = kind.values;
    if (typeof value !== 'string' || !value || kinds.has(value))
      throw new Error(`Duplicate or invalid review effect kind: ${String(value)}`);
    kinds.add(value);
  }
  const effect = z.union([
    toolApprovalReviewSchema.shape.effect.unwrap(),
    effects[0]!,
    ...effects.slice(1),
  ]);
  const approval = toolApprovalReviewSchema.extend({ effect: effect.optional() });
  const detail = z.discriminatedUnion('kind', [approval, humanWaitReviewSchema]);
  const listed = z.discriminatedUnion('kind', [
    approval,
    humanWaitReviewSchema,
    engineReviewSchema,
  ]);
  return [
    defineOperation({
      ...reviewsListOperation,
      outputSchema: reviewsListOutput.extend({ reviews: z.array(listed) }),
    }),
    defineOperation({ ...reviewsGetOperation, outputSchema: detail }),
    reviewsResolveOperation,
  ] as const;
}
