/**
 * Approval persistence (COR-2376 slice S14): the durable records of a pending approval override, of
 * an approval resolution that started, and of a review resolution, their retrying writers, the
 * pruning of the records that no longer apply, and the committed fire approvals. Built by
 * `constructBureau` and reached only through `createBureau`; fire approval restore, recovered runs,
 * review announcements, review records, review resolution, run creation, run operations and
 * session restore call into it.
 */
import {
  APPROVAL_EXPIRED_OUTCOME,
  APPROVAL_INTERRUPTED_OUTCOME,
  settleCall,
  withCanceledTask,
} from '../a2a-continuation';
import type { AgentDefinitions } from '../agent-catalog';
import type {
  ApprovalPeerRecovery,
  PendingReview,
  ResolveReviewInput,
  ReviewedApprovalRecovery,
  SessionPendingReview,
} from '../bureau-types/reviews';
import { type BureauCore, REVIEW_AUDIT_OUTBOX_NAMESPACE, type ReviewAuditAttachment } from './core';
import { BureauError, ReviewAlreadyResolvedError } from '../bureau-errors';
import type { AgentSession, JSONValue } from '@lostgradient/operative';
import { getOwn } from 'conversationalist';
import type { ReviewDecisionRequest } from '../review-decision-record';
import { SESSION_PERSISTENCE_MAXIMUM_ATTEMPTS } from '../bureau-construction-support';
import {
  type ApprovalAsRead,
  approvalGrantsOf,
  isJsonObject,
  omitKey,
  omitKeysWithPrefix,
  omitStartedRecord,
  omitStartedRecordsWithPrefix,
  readApprovalResolutionStarted,
  storedRoundOf,
  type TaskApprovalExpiry,
  wasAskedAgain,
  writeApprovalResolutionStarted,
} from '../approval-state-records';
import {
  type ApprovalToClose,
  approvalsHeldOf,
  type ClosedApprovals,
  hasLapsedIn,
  isSettledIn,
  isTaskCanceled,
  wasCanceled,
  wasStoppedIn,
  withoutCanceledApprovals,
} from '../canceled-approvals';
import { committedFireApprovalIds, withoutFireApprovals } from '../scheduled-fire-review-state';
import { ownEntry } from '../own-entry';
import { releaseOfCanceled } from '../deletion-release';
import { serializeUnknownError } from '../serialization';

/** The callables approval persistence reads from elsewhere in `constructBureau`. */
export interface ApprovalPersistencePeers {
  /** Lists the reviews that are pending. */
  readonly listPendingReviews: () => SessionPendingReview[];
}

type ToolApprovalReview = Extract<PendingReview, { kind: 'tool-approval' }>;

/** What the cancel of a run closes and records besides its approvals. */
export interface CancelScope {
  readonly onlyWaiting?: boolean;
  readonly endsRun?: boolean;
  readonly a2aTask?: string | undefined;
}

/** Builds the approval persistence of one Bureau. Synchronous, and registers nothing. */
export function createApprovalPersistence<D extends AgentDefinitions>(
  core: BureauCore<D>,
  peers: ApprovalPersistencePeers,
) {
  const {
    options,
    runtimeServices,
    store,
    runtime,
    diagnose,
    resolvedReviewIds,
    resolvingReviewIds,
    interruptedApprovals,
    pendingApprovalRounds,
    scheduledFireApprovalRuns,
    sessionPersistenceRetryDelayMilliseconds,
    sessionPersistenceSleep,
  } = core;

  /**
   * The approvals a cancel here left to an answer under way, which are closed if they are asked
   * again. For a run that this host stops, since no other host answers one that is still going. The
   * task's record says it of any other.
   */
  const canceledWhileDeciding = new Set<string>();

  function reviewAuditOutboxAttachment(
    attachment: ReviewAuditAttachment | undefined,
  ): readonly { namespace: string; payload: JSONValue }[] {
    if (!attachment) return [];
    return [
      {
        namespace: REVIEW_AUDIT_OUTBOX_NAMESPACE,
        // `attachment.detail` is typed `unknown` to match `AuditTrail.record()`'s
        // own `detail` field (a `PendingReview` snapshot plus decision/reason
        // strings) — every existing out-of-band audit write already assumes
        // this shape is JSON-safe and passes it straight to `JSON.stringify`
        // with no further serialization (`writeOutOfBandRecord`), so this
        // cast asserts nothing new; it only carries that same, already-relied-
        // on assumption across the `SessionOutboxEntry.payload: JSONValue`
        // boundary.
        payload: attachment as unknown as JSONValue,
      },
    ];
  }

  /**
   * One update of a session that closes the approvals of a canceled run, with the release of what
   * their calls reserved. `change` puts those releases in the array it is given. The store takes
   * them ahead of the update, and only the update knows them, so one that finds others runs again.
   */
  async function updateClosing(
    sessionId: string,
    change: (
      session: AgentSession | undefined,
      releases: ReviewAuditAttachment[],
    ) => AgentSession | undefined | Promise<AgentSession | undefined>,
  ): Promise<void> {
    const attempt = async (
      sent: readonly ReviewAuditAttachment[],
    ): Promise<readonly ReviewAuditAttachment[] | undefined> => {
      let others: ReviewAuditAttachment[] | undefined;
      await runtime.sessionStore?.update(
        sessionId,
        async (session) => {
          const releases: ReviewAuditAttachment[] = [];
          const next = await change(session, releases);
          const differs = JSON.stringify(releases) !== JSON.stringify(sent);
          others = next !== undefined && differs ? releases : undefined;
          return others === undefined ? next : undefined;
        },
        { outbox: sent.flatMap(reviewAuditOutboxAttachment) },
      );
      return others;
    };
    let others = await attempt([]);
    while (others !== undefined) others = await attempt(others);
  }

  /**
   * Keeps an approval that waits, with its round. Resolves false, and keeps nothing, for a review
   * the session holds as settled: whoever settled it has the last word, and the agent went on. A
   * question that comes after the cancel of its run is settled by the same write, unasked.
   */
  async function persistPendingApprovalOverride(
    sessionId: string,
    reviewId: string,
    approval: ToolApprovalReview['approval'],
  ): Promise<boolean> {
    if (!runtime.sessionStore) return true;
    const serializedApproval = JSON.parse(JSON.stringify(approval)) as JSONValue;
    const runId = approval.approvalBinding?.runId;
    const task = runId ? await core.tasks.record(runId) : undefined;
    const origin = task?.origin;
    const reviewed = origin && Object.hasOwn(origin, 'reviewedTool') ? origin : undefined;
    if (approval.approvalBinding?.agentId.startsWith('reviewed:') && !reviewed)
      throw new Error('Reviewed approval has no durable provenance');
    const round = pendingApprovalRounds.get(reviewId) ?? 0;
    let settled = false;
    let canceled = false;
    await updateClosing(sessionId, (session, releases) => {
      canceled = false;
      settled = isSettledIn(session!.metadata, reviewId);
      if (settled) return undefined;
      if (
        runId !== undefined &&
        !scheduledFireApprovalRuns.has(runId) &&
        (canceledWhileDeciding.has(reviewId) || wasCanceled(session!.metadata, runId, task))
      ) {
        canceled = true;
        settled = true;
        const { agentName } = session!;
        const release = releaseOfCanceled(core, {
          id: reviewId,
          runId,
          agentName,
          round,
          approval,
        });
        if (release !== undefined) releases.push(release);
        return withoutCanceledApprovals(session!, runId, [{ id: reviewId, interrupted: false }]);
      }
      return {
        ...session!,
        metadata: {
          ...session!.metadata,
          approvalResolutionStartedIds: omitStartedRecord(
            session!.metadata['approvalResolutionStartedIds'],
            reviewId,
          ),
          pendingApprovalOverrides: {
            ...(isJsonObject(session!.metadata['pendingApprovalOverrides'])
              ? session!.metadata['pendingApprovalOverrides']
              : {}),
            [reviewId]: serializedApproval,
          },
          ...(reviewed
            ? {
                reviewedApprovalProvenance: {
                  ...(isJsonObject(session!.metadata['reviewedApprovalProvenance'])
                    ? session!.metadata['reviewedApprovalProvenance']
                    : {}),
                  [reviewId]: JSON.parse(JSON.stringify(reviewed)) as JSONValue,
                },
              }
            : {}),
          // Written with the override in one update, so a round never outlives or
          // trails the approval it counts.
          pendingApprovalRounds: {
            ...(isJsonObject(session!.metadata['pendingApprovalRounds'])
              ? session!.metadata['pendingApprovalRounds']
              : {}),
            [reviewId]: round,
          },
        },
      };
    });
    // The step that asked still shows the approval, and nobody may answer it.
    if (canceled) resolvedReviewIds.add(reviewId);
    return !settled;
  }

  /**
   * Closes every tool approval `runId` waits on, for a run that is canceled: those its session holds
   * and `listed`, the ones this process lists. One update of the session, retried as every write of
   * a session is. An approval whose answer is being carried out is left to it, on any host. With
   * `onlyWaiting`, for a run that has ended, nothing changes unless it waits on an approval that has
   * not run out. The same write records the end of a run that no host saves, for `endsRun`, and that
   * the A2A task `a2aTask` of a run that waited goes no further.
   */
  async function closeCanceledApprovals(
    sessionId: string,
    runId: string,
    listed: readonly ToolApprovalReview[],
    { onlyWaiting = false, endsRun = false, a2aTask }: CancelScope = {},
  ): Promise<ClosedApprovals> {
    const nothing = { closed: [], deciding: [], waited: false };
    let outcome: ClosedApprovals = { ...nothing, agentName: undefined };
    const listedHere = new Map(listed.map((review) => [review.id, review]));
    const close = async (
      session: AgentSession | undefined,
      releases: ReviewAuditAttachment[],
    ): Promise<AgentSession | undefined> => {
      if (session === undefined) {
        // A run with no chat has its approvals in this process only.
        const closed = listed.map(({ id }) => ({ id, approval: undefined, round: 0 }));
        outcome = { ...nothing, closed, waited: closed.length > 0, agentName: undefined };
        return undefined;
      }
      outcome = { ...nothing, agentName: session.agentName };
      const { metadata } = session;
      const held = metadata['pendingApprovalOverrides'];
      const now = core.shownClock.now();
      const open = new Set([
        ...approvalsHeldOf(metadata, runId),
        ...[...listedHere.keys()].filter((id) => !isSettledIn(metadata, id)),
      ]);
      const waited = [...open].some((id) => !hasLapsedIn(metadata, id, now));
      const started = readApprovalResolutionStarted(metadata['approvalResolutionStartedIds']);
      const deciding: string[] = [];
      const closing: ApprovalToClose[] = [];
      for (const id of open) {
        const decision = started.find((record) => record.id === id);
        if (decision !== undefined && (await isDecisionUnderWay(id, decision.process))) {
          deciding.push(id);
        } else closing.push({ id, interrupted: decision !== undefined });
      }
      if (onlyWaiting && !waited) return undefined;
      outcome = {
        ...outcome,
        closed: closing.map(({ id }) => ({
          id,
          approval: isJsonObject(held) ? getOwn(held, id) : undefined,
          round: storedRoundOf(metadata, id),
        })),
        deciding,
        waited,
      };
      const ends = endsRun && metadata['lastRunId'] === runId;
      const endsTask = a2aTask !== undefined && open.size > 0;
      if (closing.length === 0 && !ends && !endsTask) return undefined;
      const { agentName } = session;
      for (const { id, interrupted } of closing) {
        // A call that may have run keeps what it reserved.
        if (interrupted) continue;
        const saved = isJsonObject(held) ? getOwn(held, id) : undefined;
        const approval =
          (saved as unknown as ToolApprovalReview['approval'] | undefined) ??
          listedHere.get(id)?.approval;
        if (approval === undefined) continue;
        const round = storedRoundOf(metadata, id);
        const release = releaseOfCanceled(core, { id, runId, agentName, round, approval });
        if (release !== undefined) releases.push(release);
      }
      const closed = withoutCanceledApprovals(session, runId, closing);
      const next = endsTask ? withCanceledTask(closed, a2aTask) : closed;
      if (!ends) return next;
      return {
        ...next,
        metadata: {
          ...next.metadata,
          lastRunStatus: 'aborted',
          lastFinishReason: 'aborted',
          lastRunEndReason: null,
        },
      };
    };
    let lastError: unknown;
    for (let attempt = 1; attempt <= SESSION_PERSISTENCE_MAXIMUM_ATTEMPTS; attempt += 1) {
      try {
        await updateClosing(sessionId, close);
        for (const id of outcome.deciding) canceledWhileDeciding.add(id);
        return outcome;
      } catch (error) {
        lastError = error;
        if (attempt < SESSION_PERSISTENCE_MAXIMUM_ATTEMPTS) {
          await sessionPersistenceSleep(sessionPersistenceRetryDelayMilliseconds);
        }
      }
    }
    throw lastError;
  }

  /**
   * Records that a decision is about to act. Resolves false, and records nothing, for a review the
   * session holds as settled: another process, whose clock may be ahead, has the last word on it.
   */
  async function persistApprovalResolutionStarted(
    sessionId: string,
    reviewId: string,
    peerRecovery?: ApprovalPeerRecovery,
    reviewedRecovery?: ReviewedApprovalRecovery,
  ): Promise<boolean> {
    if (!runtime.sessionStore) return true;
    let settled = false;
    await runtime.sessionStore.update(sessionId, (session) => {
      if (!session) return session;
      settled = isSettledIn(session.metadata, reviewId);
      if (settled) return undefined;
      const started = readApprovalResolutionStarted(
        session.metadata['approvalResolutionStartedIds'],
      );
      const { processId } = core.processLease;
      // Who is deciding, so another process can tell a decision under way from one left behind.
      const decider = processId === undefined ? {} : { process: processId };
      return {
        ...session,
        metadata: {
          ...session.metadata,
          approvalResolutionStartedIds: writeApprovalResolutionStarted(
            started.some((record) => record.id === reviewId)
              ? started.map((record) =>
                  record.id === reviewId
                    ? {
                        ...record,
                        ...decider,
                        ...(peerRecovery === undefined ? {} : { peerRecovery }),
                      }
                    : record,
                )
              : [
                  // Another call of the chat may be under decision too, and keeps its own record.
                  ...started,
                  {
                    id: reviewId,
                    startedAt: runtimeServices.clock.now(),
                    ...decider,
                    ...(peerRecovery === undefined ? {} : { peerRecovery }),
                    ...(reviewedRecovery === undefined ? {} : { reviewedRecovery }),
                  },
                ],
          ),
        },
      };
    });
    return !settled;
  }

  async function prunePersistedPendingApprovalOverrides(
    sessionId: string,
    reviewIdPrefix: string,
  ): Promise<void> {
    if (!runtime.sessionStore) return;
    await runtime.sessionStore.update(sessionId, (session) => {
      if (!session) return session;
      const current = session.metadata['pendingApprovalOverrides'];
      const remaining =
        typeof current === 'object' && current !== null && !Array.isArray(current)
          ? omitKeysWithPrefix(current as Record<string, JSONValue>, reviewIdPrefix)
          : current;
      const currentStarted = session.metadata['approvalResolutionStartedIds'];
      const remainingStarted =
        currentStarted === undefined
          ? undefined
          : omitStartedRecordsWithPrefix(currentStarted, reviewIdPrefix);
      const currentRounds = session.metadata['pendingApprovalRounds'];
      const remainingRounds = isJsonObject(currentRounds)
        ? omitKeysWithPrefix(currentRounds, reviewIdPrefix)
        : currentRounds;
      return {
        ...session,
        metadata: {
          ...session.metadata,
          ...(remainingRounds === undefined ? {} : { pendingApprovalRounds: remainingRounds }),
          ...(remaining === undefined ? {} : { pendingApprovalOverrides: remaining }),
          ...(remainingStarted === undefined
            ? {}
            : { approvalResolutionStartedIds: remainingStarted }),
        },
      };
    });
  }

  async function retryRunDeletionPersistenceWrite(
    operation: 'pending-approvals' | 'resolved-reviews',
    sessionId: string,
    reviewIdPrefix: string,
  ): Promise<void> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= SESSION_PERSISTENCE_MAXIMUM_ATTEMPTS; attempt += 1) {
      try {
        if (operation === 'pending-approvals') {
          await prunePersistedPendingApprovalOverrides(sessionId, reviewIdPrefix);
        } else {
          await prunePersistedResolvedReviewIds(sessionId, reviewIdPrefix);
        }
        return;
      } catch (error) {
        lastError = error;
        if (attempt < SESSION_PERSISTENCE_MAXIMUM_ATTEMPTS) {
          await sessionPersistenceSleep(sessionPersistenceRetryDelayMilliseconds);
        }
      }
    }
    throw lastError;
  }

  /**
   * Takes an approval that ended out of those that wait, as it was read. Resolves false, and takes
   * nothing, when the session holds a newer question under the same id. `amend` is what else the end
   * changes in the session, and `auditAttachment` the audit entry of the end, both in the same write.
   */
  async function prunePersistedInvalidApprovalReviewState(
    sessionId: string,
    runId: string,
    reviewId: string,
    read: ApprovalAsRead,
    amend: (session: AgentSession) => AgentSession = (session) => session,
    auditAttachment?: ReviewAuditAttachment,
  ): Promise<boolean> {
    if (!runtime.sessionStore) return true;
    let askedAgain = false;
    const outbox = reviewAuditOutboxAttachment(auditAttachment);
    const prune = (session: AgentSession | undefined): AgentSession | undefined => {
      if (!session) return session;
      askedAgain = wasAskedAgain(session.metadata, reviewId, read);
      if (askedAgain) return undefined;
      const currentPending = session.metadata['pendingApprovalOverrides'];
      let persistedApprovalOverrides = currentPending;
      if (
        typeof currentPending === 'object' &&
        currentPending !== null &&
        !Array.isArray(currentPending)
      ) {
        const { [reviewId]: _removed, ...remaining } = currentPending as Record<string, JSONValue>;
        persistedApprovalOverrides = remaining;
      }

      let hasRemainingApprovalForRun = false;
      if (
        typeof persistedApprovalOverrides === 'object' &&
        persistedApprovalOverrides !== null &&
        !Array.isArray(persistedApprovalOverrides)
      ) {
        for (const id of Object.keys(persistedApprovalOverrides)) {
          if (id.startsWith(`approval:${runId}:`)) {
            hasRemainingApprovalForRun = true;
            break;
          }
        }
      }
      let lastRequestAuthorities = session.metadata['lastRequestAuthorities'];
      if (
        !hasRemainingApprovalForRun &&
        typeof lastRequestAuthorities === 'object' &&
        lastRequestAuthorities !== null &&
        !Array.isArray(lastRequestAuthorities)
      ) {
        const { [runId]: _removed, ...remainingAuthorities } = lastRequestAuthorities as Record<
          string,
          JSONValue
        >;
        lastRequestAuthorities = remainingAuthorities;
      }

      const currentRounds = session.metadata['pendingApprovalRounds'];
      return amend({
        ...session,
        metadata: {
          ...session.metadata,
          ...(persistedApprovalOverrides !== currentPending
            ? { pendingApprovalOverrides: persistedApprovalOverrides }
            : {}),
          ...(lastRequestAuthorities !== session.metadata['lastRequestAuthorities']
            ? { lastRequestAuthorities }
            : {}),
          // The round counts supersessions of an approval that is gone (COR-1596).
          ...(isJsonObject(currentRounds)
            ? { pendingApprovalRounds: omitKey(currentRounds, reviewId) }
            : {}),
        },
      });
    };
    await runtime.sessionStore.update(sessionId, prune, { outbox });
    return !askedAgain;
  }

  async function prunePersistedInvalidApprovalReviewStateWithRetry(
    sessionId: string,
    runId: string,
    reviewId: string,
    read: ApprovalAsRead,
    amend?: (session: AgentSession) => AgentSession,
    auditAttachment?: ReviewAuditAttachment,
  ): Promise<boolean> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= SESSION_PERSISTENCE_MAXIMUM_ATTEMPTS; attempt += 1) {
      try {
        return await prunePersistedInvalidApprovalReviewState(
          sessionId,
          runId,
          reviewId,
          read,
          amend,
          auditAttachment,
        );
      } catch (error) {
        lastError = error;
        if (attempt < SESSION_PERSISTENCE_MAXIMUM_ATTEMPTS) {
          await sessionPersistenceSleep(sessionPersistenceRetryDelayMilliseconds);
        }
      }
    }
    throw lastError;
  }

  /**
   * Keeps an approval that waits, as {@link persistPendingApprovalOverride} does. The run can be
   * canceled on another host meanwhile. That cancel records it on the task before it last looks for
   * approvals to close, so one that is stored ahead of the read here is closed by one of the two.
   * The engine does not say it: a closing host leaves its runs `cancelled` there as well.
   */
  async function persistPendingApprovalOverrideWithRetry(
    sessionId: string,
    reviewId: string,
    approval: Extract<PendingReview, { kind: 'tool-approval' }>['approval'],
  ): Promise<boolean> {
    const runId = approval.approvalBinding?.runId;
    let lastError: unknown;
    for (let attempt = 1; attempt <= SESSION_PERSISTENCE_MAXIMUM_ATTEMPTS; attempt += 1) {
      try {
        const kept = await persistPendingApprovalOverride(sessionId, reviewId, approval);
        if (!kept || runId === undefined || !isTaskCanceled(await core.tasks.record(runId)))
          return kept;
        return await persistPendingApprovalOverride(sessionId, reviewId, approval);
      } catch (error) {
        lastError = error;
        if (attempt < SESSION_PERSISTENCE_MAXIMUM_ATTEMPTS) {
          await sessionPersistenceSleep(sessionPersistenceRetryDelayMilliseconds);
        }
      }
    }
    throw lastError;
  }

  async function persistApprovalResolutionStartedWithRetry(
    sessionId: string,
    reviewId: string,
    peerRecovery?: ApprovalPeerRecovery,
    reviewedRecovery?: ReviewedApprovalRecovery,
  ): Promise<void> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= SESSION_PERSISTENCE_MAXIMUM_ATTEMPTS; attempt += 1) {
      let recorded: boolean;
      try {
        recorded = await persistApprovalResolutionStarted(
          sessionId,
          reviewId,
          peerRecovery,
          reviewedRecovery,
        );
      } catch (error) {
        lastError = error;
        if (attempt < SESSION_PERSISTENCE_MAXIMUM_ATTEMPTS) {
          await sessionPersistenceSleep(sessionPersistenceRetryDelayMilliseconds);
        }
        continue;
      }
      if (recorded) return;
      throw new ReviewAlreadyResolvedError(`Review with id "${reviewId}" is already resolved`);
    }
    throw lastError;
  }

  function peerRecoveryForApproval(
    review: Extract<PendingReview, { kind: 'tool-approval' }>,
    input: ResolveReviewInput,
    request: ReviewDecisionRequest,
  ): ApprovalPeerRecovery | undefined {
    if (input.decision !== 'approve') return undefined;
    const revision = review.approval.approvalBinding?.toolDefinitionRevision;
    if (revision === undefined || !options.recoverableStartedApprovals?.has(revision)) {
      return undefined;
    }
    const effectiveArguments = Object.prototype.hasOwnProperty.call(input, 'arguments')
      ? input.arguments
      : review.approval.arguments;
    const argumentsRecord = isJsonObject(effectiveArguments as JSONValue)
      ? (effectiveArguments as Record<string, JSONValue>)
      : undefined;
    const message = argumentsRecord?.['message'];
    if (typeof message !== 'string' || message.trim().length === 0) return undefined;
    return {
      version: 1,
      toolDefinitionRevision: revision,
      durableOperationKey: `approval-resume:v1:${review.id}`,
      request,
      arguments: { message },
    };
  }

  async function persistReviewResolution(
    sessionId: string,
    reviewId: string,
    removePendingApproval: boolean,
    runId: string,
    // AB-391 (Codex P1 review finding, PR #601, "Distinguish concurrent
    // resolvers from commit retries"): this call's OWN decision identity,
    // persisted alongside `resolvedReviewIds` (as `resolvedReviewDecisions`)
    // so a later attempt that finds `reviewId` already resolved can tell
    // apart two cases that both look identical from `resolvedReviewIds`
    // alone: THIS SAME caller's own retry after an ambiguous commit (the
    // persisted decision matches), versus a DIFFERENT resolver's genuinely
    // different decision having already won a race (two Bureau instances
    // sharing a session store, both resolving the same still-pending
    // review). See the `resolvedReviewIds.includes(reviewId)` branch below.
    decision: 'approve' | 'deny' | 'reject',
    principal: string,
    reason: string | undefined,
    // AB-391: the decision's audit payload, appended as a `session.attachment`
    // outbox entry in the SAME `conditionalBatch` as this function's own
    // `sessionStore.update()` commit below — see `reviewAuditOutboxAttachment`.
    // Unlike this function, `persistPendingApprovalOverride` (the
    // tool-approval re-gate path) takes no such parameter: its commit writes
    // the REPLACEMENT approval, and coupling the superseded review's own
    // audit payload — which embeds its now-revoked ORIGINAL approval token —
    // into that same batch would put both tokens in one commit, a real
    // behavioral difference (see `recordReviewStatusTransition`'s own doc
    // comment on the `superseded` branch).
    auditAttachment?: ReviewAuditAttachment,
    // COR-1828: the tool the decision asked to remember. It joins the session's `approvalGrants`
    // in this same commit, so the grant and the decision land together or not at all.
    rememberTool?: string,
    /** Recovery-only guard evaluated against the fresh session immediately before its CAS write. */
    commitGuard?: () => Promise<boolean>,
    /** What else the decision changes in the session, applied to the value this commit stores. */
    amend: (session: AgentSession) => AgentSession = (session) => session,
    // AB-391 (Codex review finding, PR #601, "Detect when the resolution
    // update appends nothing"): returns whether the `sessionStore.update()`
    // call below actually committed — `false` when the updater returned
    // `undefined` (e.g. the session was concurrently deleted between this
    // review being read and this call running), in which case NEITHER the
    // resolution NOR the coupled `auditAttachment` outbox entry was
    // appended. A caller that ignored this return and unconditionally
    // treated the audit record as "already appended" would suppress the
    // fallback direct write in `recordReviewDecision` for a decision that
    // in fact recorded no durable audit trace at all.
  ): Promise<boolean> {
    if (!runtime.sessionStore) return false;
    // AB-391 (Codex P1 review finding, PR #601, "Avoid reattaching audits
    // after an ambiguous commit"): set by the updater below when this
    // `reviewId` is ALREADY present in the session's `resolvedReviewIds` —
    // meaning some earlier commit already durably landed this exact
    // decision (and its coupled audit attachment), most likely because a
    // prior call's `conditionalBatch` committed but the call back still
    // rejected (the fault-engine test helper's own `fail-after-commit`
    // boundary names exactly this ambiguous outcome: a lost
    // acknowledgement). The updater returns `undefined` in that case so
    // `sessionStore.update()` never calls `commit()` at all — no re-commit,
    // no second `session.attachment` outbox entry at a fresh ordinal (which
    // would carry a distinct `dedupeKey` from the one the earlier commit
    // already wrote, so the `dedupeKey` guard alone could not have caught
    // it). Detected HERE, inside the updater, rather than via a separate
    // read-then-decide check before retrying: the updater already reads the
    // CAS-fresh session body on every attempt (including a fresh call from
    // `persistReviewResolutionWithRetry`'s cleanup-pending retry path, not
    // just an in-loop retry of THIS call), so this is the one place that
    // sees every attempt's live state without an extra read.
    let alreadyLanded = false;
    let conflictingDecision: { decision?: string; principal?: string; reason?: string } | undefined;
    const committed = await runtime.sessionStore.update(
      sessionId,
      async (session) => {
        if (!session) return session;
        const currentResolved = session.metadata['resolvedReviewIds'];
        const persistedResolvedReviewIds: string[] = [];
        if (Array.isArray(currentResolved)) {
          for (const id of currentResolved) {
            if (typeof id === 'string') persistedResolvedReviewIds.push(id);
          }
        }
        if (persistedResolvedReviewIds.includes(reviewId)) {
          // AB-391 (Codex P1 review finding, PR #601, "Distinguish
          // concurrent resolvers from commit retries"): `resolvedReviewIds`
          // alone cannot tell this call's own ambiguous-commit retry apart
          // from a DIFFERENT resolver's already-won, genuinely different
          // decision — both look identical here. Compare against the
          // persisted decision identity instead. A resolution recorded
          // before this field existed (`prior === undefined`) is treated as
          // benign/own-retry, matching this fix's own backward-compatible
          // default.
          const currentDecisionsRaw = session.metadata['resolvedReviewDecisions'];
          const currentDecisions: Record<string, JSONValue> =
            typeof currentDecisionsRaw === 'object' &&
            currentDecisionsRaw !== null &&
            !Array.isArray(currentDecisionsRaw)
              ? (currentDecisionsRaw as Record<string, JSONValue>)
              : {};
          const priorRaw = ownEntry(currentDecisions, reviewId);
          const prior =
            typeof priorRaw === 'object' && priorRaw !== null && !Array.isArray(priorRaw)
              ? (priorRaw as Record<string, JSONValue>)
              : undefined;
          if (prior !== undefined) {
            const priorDecision =
              typeof prior['decision'] === 'string' ? prior['decision'] : undefined;
            const priorPrincipal =
              typeof prior['principal'] === 'string' ? prior['principal'] : undefined;
            const priorReason = typeof prior['reason'] === 'string' ? prior['reason'] : undefined;
            const isSameDecision =
              priorDecision === decision && priorPrincipal === principal && priorReason === reason;
            if (!isSameDecision) {
              conflictingDecision = {
                ...(priorDecision !== undefined ? { decision: priorDecision } : {}),
                ...(priorPrincipal !== undefined ? { principal: priorPrincipal } : {}),
                ...(priorReason !== undefined ? { reason: priorReason } : {}),
              };
              return undefined;
            }
          }
          alreadyLanded = true;
          return undefined;
        }
        const currentPending = session.metadata['pendingApprovalOverrides'];
        let persistedApprovalOverrides = currentPending;
        if (
          removePendingApproval &&
          typeof currentPending === 'object' &&
          currentPending !== null &&
          !Array.isArray(currentPending)
        ) {
          const { [reviewId]: _removed, ...remaining } = currentPending as Record<
            string,
            JSONValue
          >;
          persistedApprovalOverrides = remaining;
        }
        const run = store.getRun(runId);
        let hasRemainingReviews = false;
        for (const review of peers.listPendingReviews()) {
          if (review.runId !== runId) continue;
          hasRemainingReviews = true;
          break;
        }
        let lastRequestAuthorities = session.metadata['lastRequestAuthorities'];
        // A run another host canceled can still read as running here.
        const runHasEnded =
          (run !== undefined && run.status !== 'running') || wasStoppedIn(session.metadata, runId);
        if (
          runHasEnded &&
          !hasRemainingReviews &&
          typeof lastRequestAuthorities === 'object' &&
          lastRequestAuthorities !== null &&
          !Array.isArray(lastRequestAuthorities)
        ) {
          const { [runId]: _removed, ...remainingAuthorities } = lastRequestAuthorities as Record<
            string,
            JSONValue
          >;
          lastRequestAuthorities = remainingAuthorities;
        }
        if (commitGuard !== undefined && !(await commitGuard())) return undefined;
        return amend({
          ...session,
          metadata: {
            ...session.metadata,
            approvalResolutionStartedIds: omitStartedRecord(
              session.metadata['approvalResolutionStartedIds'],
              reviewId,
            ),
            ...(rememberTool === undefined
              ? {}
              : {
                  approvalGrants: [
                    ...new Set([...approvalGrantsOf(session.metadata), rememberTool]),
                  ],
                }),
            // `resolvedReviewIds` is guaranteed to NOT already include
            // `reviewId` here — the `alreadyLanded`/`conflictingDecision`
            // early returns above handle that case before this object is
            // ever built.
            resolvedReviewIds: [...persistedResolvedReviewIds, reviewId],
            // AB-391: this call's own decision identity, persisted so a
            // LATER attempt that finds `reviewId` already resolved can
            // compare against it — see the `resolvedReviewIds.includes`
            // branch above.
            resolvedReviewDecisions: {
              ...(isJsonObject(session.metadata['resolvedReviewDecisions'])
                ? session.metadata['resolvedReviewDecisions']
                : {}),
              [reviewId]: {
                decision,
                principal,
                ...(reason !== undefined ? { reason } : {}),
              },
            },
            ...(removePendingApproval
              ? {
                  pendingApprovalOverrides: persistedApprovalOverrides,
                  // The round counts supersessions of an approval that is pending; a decided
                  // one has none to count (COR-1596).
                  ...(isJsonObject(session.metadata['pendingApprovalRounds'])
                    ? {
                        pendingApprovalRounds: omitKey(
                          session.metadata['pendingApprovalRounds'],
                          reviewId,
                        ),
                      }
                    : {}),
                }
              : {}),
            ...(removePendingApproval &&
            isJsonObject(session.metadata['approvalPeerRecoveryResults'])
              ? {
                  approvalPeerRecoveryResults: omitKey(
                    session.metadata['approvalPeerRecoveryResults'],
                    reviewId,
                  ),
                }
              : {}),
            ...(lastRequestAuthorities !== session.metadata['lastRequestAuthorities']
              ? { lastRequestAuthorities }
              : {}),
            // COR-1596: a fire is never on the store, so what ends with its approval is read
            // from the session's own record of the fire's approvals, which keeps the authority
            // while a sibling, one expired but not yet swept included, still holds it.
            ...(removePendingApproval && !run && scheduledFireApprovalRuns.has(runId)
              ? (withoutFireApprovals(session.metadata, runId, (id) => id === reviewId) ?? {})
              : {}),
          },
        });
      },
      { outbox: reviewAuditOutboxAttachment(auditAttachment) },
    );
    if (conflictingDecision) {
      // AB-391 (Codex P1 review finding, PR #601, "Distinguish concurrent
      // resolvers from commit retries"): a DIFFERENT resolver's decision
      // already durably won this review — this call made no partial
      // commitment of its own (the updater returned `undefined` before
      // building any candidate object), so reporting a fabricated success
      // here (the pre-fix behavior) would return a result, and dispatch a
      // live event, contradicting the sole durable audit record. Mirrors
      // the existing `reviewResolutionCleanupPending` CONFLICT shape
      // (`resolveReview`'s own "already resolved" throw) rather than
      // inventing a new error shape for the same underlying situation.
      throw new BureauError(
        `Review "${reviewId}" was already resolved as "${conflictingDecision.decision ?? 'unknown'}" by a different resolver`,
        'CONFLICT',
      );
    }
    if (alreadyLanded) return true;
    return committed !== undefined;
  }

  async function persistReviewResolutionWithRetry(
    sessionId: string,
    reviewId: string,
    removePendingApproval: boolean,
    runId: string,
    decision: 'approve' | 'deny' | 'reject',
    principal: string,
    reason: string | undefined,
    auditAttachment?: ReviewAuditAttachment,
    rememberTool?: string,
    commitGuard?: () => Promise<boolean>,
    amend?: (session: AgentSession) => AgentSession,
    // AB-391: see `persistReviewResolution`'s own doc comment on this
    // return value, including its `alreadyLanded` handling of an ambiguous
    // prior commit — that check runs on EVERY call to
    // `persistReviewResolution` below, including a retry in this loop AND a
    // wholly separate later call from the `reviewResolutionCleanupPending`
    // path, so this loop itself needs no extra ambiguous-commit handling of
    // its own.
  ): Promise<boolean> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= SESSION_PERSISTENCE_MAXIMUM_ATTEMPTS; attempt += 1) {
      try {
        return await persistReviewResolution(
          sessionId,
          reviewId,
          removePendingApproval,
          runId,
          decision,
          principal,
          reason,
          auditAttachment,
          rememberTool,
          commitGuard,
          amend,
        );
      } catch (error) {
        // AB-391 (Codex P1 review finding, PR #601, "Distinguish concurrent
        // resolvers from commit retries"): a genuine CONFLICT — a DIFFERENT
        // resolver's decision already durably won — is not transient, so
        // retrying would only re-throw the identical CONFLICT again. Fail
        // fast instead of burning the remaining attempts and their sleeps.
        if (error instanceof BureauError && error.code === 'CONFLICT') throw error;
        lastError = error;
        if (attempt < SESSION_PERSISTENCE_MAXIMUM_ATTEMPTS) {
          await sessionPersistenceSleep(sessionPersistenceRetryDelayMilliseconds);
        }
      }
    }
    throw lastError;
  }

  async function prunePersistedResolvedReviewIds(
    sessionId: string,
    reviewIdPrefix: string,
  ): Promise<void> {
    if (!runtime.sessionStore) return;
    await runtime.sessionStore.update(sessionId, (session) => {
      if (!session) return session;
      const current = session.metadata['resolvedReviewIds'];
      const currentDecisions = session.metadata['resolvedReviewDecisions'];
      const hasDecisions =
        typeof currentDecisions === 'object' &&
        currentDecisions !== null &&
        !Array.isArray(currentDecisions);
      if (!Array.isArray(current) && !hasDecisions) return session;
      const remainingReviewIds: string[] = [];
      if (Array.isArray(current)) {
        for (const id of current) {
          if (typeof id === 'string' && !id.startsWith(reviewIdPrefix)) {
            remainingReviewIds.push(id);
          }
        }
      }
      // AB-391 (Codex P2 review finding, PR #601, "Prune decision identities
      // with resolved review IDs"): `resolvedReviewDecisions` is a sibling
      // map keyed by the same review ids as `resolvedReviewIds` — pruning
      // one without the other leaves stale decision/principal/reason data
      // for deleted runs behind forever in a long-lived session.
      const remainingDecisions = hasDecisions
        ? omitKeysWithPrefix(currentDecisions as Record<string, JSONValue>, reviewIdPrefix)
        : currentDecisions;
      return {
        ...session,
        metadata: {
          ...session.metadata,
          ...(Array.isArray(current) ? { resolvedReviewIds: remainingReviewIds } : {}),
          ...(hasDecisions ? { resolvedReviewDecisions: remainingDecisions } : {}),
        },
      };
    });
  }

  function restoreResolvedReviewIds(metadata: unknown, runId: string): void {
    const metadataRecord =
      metadata && typeof metadata === 'object' && !Array.isArray(metadata)
        ? (metadata as Record<string, unknown>)
        : undefined;
    const persistedIds = metadataRecord?.['resolvedReviewIds'];
    if (!Array.isArray(persistedIds)) return;
    for (const reviewId of persistedIds) {
      if (typeof reviewId === 'string' && reviewId.startsWith(`approval:${runId}:`)) {
        resolvedReviewIds.add(reviewId);
      }
      if (typeof reviewId === 'string' && reviewId.startsWith(`human-wait:${runId}:`)) {
        resolvedReviewIds.add(reviewId);
      }
    }
  }

  /**
   * COR-1596 — the review ids of the tool approvals a schedule fire's run has committed, read from
   * its checkpoint, which is the only source of truth for which of a fire's approvals exist,
   * whatever the fire's status. A fire writes its session as each step completes and commits the
   * step after, so the session can hold an approval the run never committed and, once recovered,
   * will not make again under the same call: what the session holds is a claim, and a reader of
   * it checks it here. `undefined` when the checkpoint cannot be read, which is diagnosed and
   * which no caller acts on: the session is left as it is for the next read.
   */
  async function readCommittedFireApprovals(
    runId: string,
    purpose: string,
  ): Promise<ReadonlySet<string> | undefined> {
    const durable = runtime.durable;
    if (durable === undefined) return undefined;
    try {
      // Strict: a tolerant read skips a step record that fails the parts check, and a step
      // skipped is a committed approval taken for an abandoned one.
      return committedFireApprovalIds(
        runId,
        await durable.checkpointStore.loadSteps(runId, { strict: true }),
      );
    } catch (error) {
      diagnose({
        level: 'error',
        scope: 'recovery',
        message: `[bureau] Could not read what schedule fire "${runId}" committed, so ${purpose}: ${serializeUnknownError(error)}`,
        cause: error,
      });
      return undefined;
    }
  }

  /**
   * Whether the decision a started record stands for is still being made. This process knows its own;
   * another one's is while that process lives. A record that names no process is settled as this one
   * found it: under way, unless this process restored it as interrupted.
   */
  async function isDecisionUnderWay(reviewId: string, decider: string | undefined) {
    const mine = core.processLease.processId;
    if (mine === undefined || decider === mine) return resolvingReviewIds.has(reviewId);
    if (decider !== undefined) return core.processLease.isLive(decider);
    return !interruptedApprovals.has(reviewId);
  }

  /**
   * Records the expiry of an A2A task's approval in its session: the approval is settled, the
   * agent's call has its outcome, the task is owed the run that goes on, and the audit entry rides
   * along. One write, so a host that stops finds all of it or none. A decision that was made and whose outcome nobody saved ends
   * here too, and the agent is told that the call may have run. Answers what became of the approval
   * instead: `settled` elsewhere, `asked-again`, when the session holds a newer question under the
   * same id, or `deciding`, when a decision is under way and has the last word.
   */
  async function persistTaskApprovalExpiry(
    review: Extract<PendingReview, { kind: 'tool-approval' }>,
    taskId: string,
    expiredAt: number,
    auditAttachment: ReviewAuditAttachment,
  ): Promise<TaskApprovalExpiry> {
    const { id: reviewId, runId, sessionId, approval, round } = review;
    const { callId, toolName } = approval;
    let became: TaskApprovalExpiry = 'settled';
    const outcomeSaying = (content: string) => ({
      result: {
        callId,
        toolCallId: callId,
        toolName,
        outcome: 'error',
        content,
        result: content,
      },
      metadata: {},
    });
    const settle = async (session: AgentSession | undefined): Promise<AgentSession | undefined> => {
      became = 'settled';
      if (session === undefined) return undefined;
      const { metadata } = session;
      const resolved = Array.isArray(metadata['resolvedReviewIds'])
        ? metadata['resolvedReviewIds']
        : [];
      if (isSettledIn(metadata, reviewId)) return undefined;
      if (wasAskedAgain(metadata, reviewId, { round, expiredAt })) {
        became = 'asked-again';
        return undefined;
      }
      const decision = readApprovalResolutionStarted(metadata['approvalResolutionStartedIds']).find(
        (record) => record.id === reviewId,
      );
      if (decision !== undefined && (await isDecisionUnderWay(reviewId, decision.process))) {
        became = 'deciding';
        return undefined;
      }
      const outcome = outcomeSaying(
        decision === undefined ? APPROVAL_EXPIRED_OUTCOME : APPROVAL_INTERRUPTED_OUTCOME,
      );
      became = 'expired';
      const waiting = metadata['pendingApprovalOverrides'];
      const rounds = metadata['pendingApprovalRounds'];
      return settleCall(
        {
          ...session,
          metadata: {
            ...metadata,
            resolvedReviewIds: [...new Set([...resolved, reviewId])],
            approvalResolutionStartedIds: omitStartedRecord(
              metadata['approvalResolutionStartedIds'],
              reviewId,
            ),
            ...(isJsonObject(waiting)
              ? { pendingApprovalOverrides: omitKey(waiting, reviewId) }
              : {}),
            ...(isJsonObject(rounds) ? { pendingApprovalRounds: omitKey(rounds, reviewId) } : {}),
          },
        },
        { taskId, runId, callId, outcome },
      );
    };
    const outbox = reviewAuditOutboxAttachment(auditAttachment);
    await runtime.sessionStore?.update(sessionId, settle, { outbox });
    return became;
  }

  return {
    closeCanceledApprovals,
    persistTaskApprovalExpiry,
    reviewAuditOutboxAttachment,
    prunePersistedPendingApprovalOverrides,
    retryRunDeletionPersistenceWrite,
    prunePersistedInvalidApprovalReviewStateWithRetry,
    persistPendingApprovalOverrideWithRetry,
    persistApprovalResolutionStartedWithRetry,
    peerRecoveryForApproval,
    persistReviewResolutionWithRetry,
    prunePersistedResolvedReviewIds,
    restoreResolvedReviewIds,
    readCommittedFireApprovals,
  };
}
