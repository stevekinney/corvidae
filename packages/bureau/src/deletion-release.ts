import { sha256HexSync } from '@lostgradient/cryptography';
import type { AgentSession, JSONValue } from '@lostgradient/operative';
import {
  verifyToolboxPendingApproval,
  type AnyToolbox,
  type SignedPendingToolApproval,
} from 'armorer';
import type { AgentDefinitions } from './agent-catalog';
import { canonicalJson } from './command-ledger';
import {
  REVIEW_AUDIT_OUTBOX_NAMESPACE,
  type BureauCore,
  type ReviewAuditAttachment,
} from './bureau-seams/core';
import type { PendingReview } from './bureau-types/reviews';
import type { DeletionReleaseClaim } from './review-decision-record';

type ReviewedApproval = Extract<PendingReview, { kind: 'tool-approval' }>['approval'];

/** An approval whose tool may have reserved something, by the agent and the run that asked. */
interface ReleasableApproval {
  readonly id: string;
  readonly runId: string;
  readonly agentName: string | undefined;
  readonly round: number;
  readonly approval: ReviewedApproval;
}

/** The release of what the call of `review` reserved. `undefined` for a tool that reserves nothing. */
export function terminalReleaseOf<D extends AgentDefinitions>(
  core: Pick<BureauCore<D>, 'terminalReviewReleases'>,
  { id, runId, agentName, round, approval }: ReleasableApproval,
): ReviewAuditAttachment['terminalRelease'] {
  let found: ReviewAuditAttachment['terminalRelease'];
  for (const [handler, { plugin, release }] of core.terminalReviewReleases ?? []) {
    const toolRevision = approval.approvalBinding?.toolDefinitionRevision;
    if (
      agentName !== `${plugin}:${release.agent}` ||
      approval.toolName !== release.tool ||
      toolRevision !== release.toolRevision
    )
      continue;
    const identifier = release.identifier(approval.arguments);
    if (typeof identifier !== 'string' || identifier.length === 0)
      throw new Error('Invalid terminal review release identifier');
    found = { handler, identifier, runId, reviewId: id, round, toolRevision };
  }
  return found;
}

/**
 * What the cancel of a run releases of an approval it closes. The update that takes the approval out
 * of the chat carries it, since nothing after that update can say what the call reserved.
 */
export function releaseOfCanceled<D extends AgentDefinitions>(
  core: Pick<BureauCore<D>, 'terminalReviewReleases'>,
  review: ReleasableApproval,
): ReviewAuditAttachment | undefined {
  const { approvalBinding } = review.approval;
  if (approvalBinding?.runId !== review.runId || approvalBinding.agentId !== review.agentName)
    return undefined;
  const terminalRelease = terminalReleaseOf(core, review);
  if (terminalRelease === undefined) return undefined;
  const { id, runId } = review;
  return {
    runId,
    type: 'terminal-release.canceled',
    principal: 'system:run-abort',
    detail: {
      review: { id, runId, kind: 'tool-approval', status: 'canceled' },
      status: 'canceled',
    },
    terminalRelease,
  };
}

/** Fence the review decision and transfer its terminal release to the session outbox. */
export async function transferDeletionRelease<D extends AgentDefinitions>(
  core: BureauCore<D>,
  toolbox: AnyToolbox,
  review: {
    id: string;
    runId: string;
    sessionId: string;
    agentName: string | undefined;
    round: number;
    approval: SignedPendingToolApproval;
  },
): Promise<boolean> {
  const candidate = [...(core.terminalReviewReleases?.values() ?? [])].some(
    ({ plugin, release }) =>
      review.agentName === `${plugin}:${release.agent}` &&
      review.approval.toolName === release.tool &&
      review.approval.approvalBinding?.toolDefinitionRevision === release.toolRevision,
  );
  if (!candidate) return false;
  const approval = verifyToolboxPendingApproval(toolbox, review.approval);
  const binding = approval.approvalBinding;
  if (!binding || binding.runId !== review.runId || binding.agentId !== review.agentName)
    throw new Error('Deletion release approval binding does not match its review');
  const attachment = terminalReleaseOf(core, { ...review, approval });
  if (!attachment) throw new Error('Deletion release contribution is unavailable');
  const sessionStore = core.runtime.sessionStore;
  if (!sessionStore) throw new Error('Deletion release requires a durable session store');
  const session = await sessionStore.load(review.sessionId);
  if (!session) throw new Error('Deletion release session is unavailable');
  const release = { ...attachment, sessionId: review.sessionId, incarnation: session.incarnation };
  const digest = sha256HexSync(canonicalJson({ approval, sessionId: review.sessionId }));
  const claim = await core.reviewDecisions.claim({
    reviewId: review.id,
    round: review.round,
    decision: 'deny',
    principal: 'system:session-deletion',
    digest,
    deletionRelease: release,
  });
  if (claim.outcome === 'conflict' || claim.outcome === 'unfenced')
    throw new Error('Review decision cannot be fenced for context deletion');
  await attachDeletionRelease(core, release, digest);
  return true;
}

/**
 * Whether the saved chat holds a decision on this review. One of a schedule's canceled run is
 * recorded as resolved with no decision, and what it reserved is still released with the chat.
 */
function isDecided(session: AgentSession, reviewId: string): boolean {
  const decisions = session.metadata['resolvedReviewDecisions'];
  return (
    decisions !== null &&
    typeof decisions === 'object' &&
    !Array.isArray(decisions) &&
    Object.hasOwn(decisions, reviewId)
  );
}

async function attachDeletionRelease<D extends AgentDefinitions>(
  core: BureauCore<D>,
  release: DeletionReleaseClaim,
  digest: string,
): Promise<void> {
  const sessionStore = core.runtime.sessionStore;
  if (!sessionStore) throw new Error('Deletion release requires a durable session store');
  if (!core.terminalReviewReleases?.has(release.handler))
    throw new Error('Deletion release contribution is unavailable');
  const payload = {
    runId: release.runId,
    type: 'terminal-release.deletion',
    principal: 'system:session-deletion',
    detail: {
      review: {
        id: release.reviewId,
        runId: release.runId,
        sessionId: release.sessionId,
        kind: 'tool-approval',
        status: 'revoked',
      },
      status: 'revoked',
    },
    terminalRelease: release,
  } as unknown as JSONValue;
  let alreadyAttached = false;
  const committed = await sessionStore.update(
    release.sessionId,
    (session) => {
      if (!session || session.incarnation !== release.incarnation) return undefined;
      const markers = session.metadata['terminalReleaseClaims'];
      const known =
        markers && typeof markers === 'object' && !Array.isArray(markers)
          ? (markers as Record<string, JSONValue>)
          : {};
      if (Object.hasOwn(known, release.reviewId)) {
        alreadyAttached = Reflect.get(known, release.reviewId) === digest;
        return undefined;
      }
      const overrides = session.metadata['pendingApprovalOverrides'];
      const rounds = session.metadata['pendingApprovalRounds'];
      const currentRound =
        rounds && typeof rounds === 'object' && !Array.isArray(rounds)
          ? (Reflect.get(rounds, release.reviewId) ?? 0)
          : 0;
      if (
        !overrides ||
        typeof overrides !== 'object' ||
        Array.isArray(overrides) ||
        sha256HexSync(
          canonicalJson({
            approval: Reflect.get(overrides, release.reviewId),
            sessionId: release.sessionId,
          }),
        ) !== digest ||
        currentRound !== release.round ||
        isDecided(session, release.reviewId)
      )
        return undefined;
      return {
        ...session,
        metadata: {
          ...session.metadata,
          terminalReleaseClaims: { ...known, [release.reviewId]: digest },
        },
      };
    },
    { outbox: [{ namespace: REVIEW_AUDIT_OUTBOX_NAMESPACE, payload }] },
  );
  if (!committed && !alreadyAttached)
    throw new Error('Pending review changed before deletion release was recorded');
}

/** Recover a claim even when the original request authority is no longer usable. */
export async function recoverDeletionReleases<D extends AgentDefinitions>(
  core: BureauCore<D>,
  session: AgentSession | undefined,
): Promise<void> {
  if (!session) return;
  const overrides = session.metadata['pendingApprovalOverrides'];
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return;
  const rounds = session.metadata['pendingApprovalRounds'];
  for (const reviewId of Object.keys(overrides)) {
    const round =
      rounds && typeof rounds === 'object' && !Array.isArray(rounds)
        ? (Reflect.get(rounds, reviewId) ?? 0)
        : 0;
    if (!Number.isSafeInteger(round) || typeof round !== 'number')
      throw new Error('Invalid approval round');
    const claim = await core.reviewDecisions.deletionRelease(reviewId, round);
    if (claim) await attachDeletionRelease(core, claim.release, claim.digest);
  }
}
