/**
 * COR-3728 — what the cancel of a run leaves of its tool approvals in the chat's session.
 *
 * One update of the session closes them: the approvals, their rounds, their started records and the
 * run's saved authority go, `resolvedReviewIds` names each as settled, and a row that shows one as
 * waiting says what became of it. An answer records that it is about to act in an update of the same
 * session, so whichever of the two commits first decides, on any host.
 *
 * Everything here reads and changes a session value. Nothing here stores anything.
 */
import type { AgentSession, JSONValue } from '@lostgradient/operative';
import { type ConversationHistory, getOwn, resolveToolResult } from 'conversationalist';

import {
  APPROVAL_INTERRUPTED_OUTCOME,
  continuationsOf,
  placeWaitingOutcomes,
} from './a2a-continuation';
import {
  isJsonObject,
  omitKey,
  omitStartedRecord,
  readApprovalResolutionStarted,
} from './approval-state-records';
import type { TaskRecord } from './task-registry';

type Metadata = Readonly<Record<string, JSONValue>>;

/** What the chat says of a call whose approval the cancel of its run closed. */
export const APPROVAL_CANCELED_OUTCOME = 'Tool approval was canceled because the run was stopped.';

/** What an answer to an approval that the cancel of `runId` closed is told. */
export const canceledReason = (runId: string, reviewId: string): string =>
  `Run "${runId}" was canceled, so review "${reviewId}" is closed`;

/** What the cancel of a run closes and records besides its approvals. */
export interface CancelScope {
  /** Whether nothing changes unless the run waits on an approval that has not run out. */
  readonly onlyWaiting?: boolean;
  /** Whether the end of the run is recorded too, because no host saves it. */
  readonly endsRun?: boolean;
  /** The A2A task of the run, which goes no further. */
  readonly a2aTask?: string | undefined;
}

/** An approval the cancel of its run closes. */
export interface ApprovalToClose {
  readonly id: string;
  /** Whether it was answered by a process that stopped before saving what came of the call. */
  readonly interrupted: boolean;
}

/** An approval the cancel of its run closed, as the session held it. */
interface ClosedApproval {
  readonly id: string;
  /** Absent for an approval the session did not hold yet. */
  readonly approval: JSONValue | undefined;
  readonly round: number;
}

/**
 * What the cancel of a run came to in its session. `closed` are the approvals this update closed,
 * and `deciding` those whose answer was given first and is still being carried out. `waited` is
 * whether the run waited on any of them, an expired one not counted.
 */
export interface ClosedApprovals {
  readonly closed: readonly ClosedApproval[];
  readonly deciding: readonly string[];
  readonly waited: boolean;
  /** The agent of the chat; absent when it has no session. */
  readonly agentName: string | undefined;
}

/** The ids of the run's approvals `metadata` holds. */
export function approvalsHeldOf(metadata: Metadata, runId: string): readonly string[] {
  const held = metadata['pendingApprovalOverrides'];
  if (!isJsonObject(held)) return [];
  return Object.keys(held).filter((id) => id.startsWith(`approval:${runId}:`));
}

/** Whether the approval `metadata` holds under `reviewId` has run out at `now`. */
export function hasLapsedIn(metadata: Metadata, reviewId: string, now: number): boolean {
  const held = metadata['pendingApprovalOverrides'];
  const approval = isJsonObject(held) && Object.hasOwn(held, reviewId) ? held[reviewId] : undefined;
  const binding = isJsonObject(approval) ? approval['approvalBinding'] : undefined;
  const expiresAt = isJsonObject(binding) ? binding['expiresAt'] : undefined;
  return typeof expiresAt === 'number' && expiresAt <= now;
}

/**
 * Whether the session holds the review as settled. The write that settles a review also takes its
 * approval out of those that wait. One that is still held there waits, whatever the mark says.
 */
export function isSettledIn(metadata: Metadata, reviewId: string): boolean {
  const resolved = metadata['resolvedReviewIds'];
  const waiting = metadata['pendingApprovalOverrides'];
  const held = isJsonObject(waiting) && Object.hasOwn(waiting, reviewId);
  return !held && Array.isArray(resolved) && resolved.includes(reviewId);
}

/** Whether the review was settled by something other than an answer, such as the cancel of its run. */
export function isClosedUnansweredIn(metadata: Metadata, reviewId: string): boolean {
  const decisions = metadata['resolvedReviewDecisions'];
  return (
    isSettledIn(metadata, reviewId) &&
    !(isJsonObject(decisions) && Object.hasOwn(decisions, reviewId))
  );
}

/** Whether the session says its last run, `runId`, was aborted by something but a closing host. */
export function wasStoppedIn(metadata: Metadata, runId: string): boolean {
  return (
    metadata['lastRunId'] === runId &&
    metadata['lastRunStatus'] === 'aborted' &&
    metadata['lastRunEndReason'] === null
  );
}

/**
 * Whether the session says that `runId`, its last run, was canceled: stopped, with nothing left to
 * answer. A run whose approval is still to be answered keeps its authority.
 */
function isRunCanceledIn(metadata: Metadata, runId: string): boolean {
  const authorities = metadata['lastRequestAuthorities'];
  return (
    wasStoppedIn(metadata, runId) &&
    !(isJsonObject(authorities) && Object.hasOwn(authorities, runId))
  );
}

/**
 * Whether `session` says that the approval was closed by the cancel of `runId`. One that ran out is
 * settled without an answer as well, and leaves what the agent is told: in the row of the call, or
 * with the task until the run has stored that row.
 */
export function isClosedByCancelIn(
  session: AgentSession,
  runId: string,
  reviewId: string,
): boolean {
  if (!isClosedUnansweredIn(session.metadata, reviewId)) return false;
  if (isRunCanceledIn(session.metadata, runId)) return true;
  const callId = reviewId.slice(`approval:${runId}:`.length);
  const row = resultOf(session.conversationHistory, callId);
  if (row !== undefined && row.outcome !== 'action_required')
    return row.content === APPROVAL_CANCELED_OUTCOME;
  return ![...continuationsOf(session.metadata).values()].some(
    ({ outcomes }) => outcomes !== undefined && Object.hasOwn(outcomes, callId),
  );
}

/**
 * Whether a task's record says that it was canceled where its run was not going. Only a cancel
 * writes a `canceled` cleanup. A `canceled` status alone also marks a run that its host left,
 * closing or killed, and the approval of such a run is still to be answered.
 */
export function isTaskCanceled(task: Pick<TaskRecord, 'settled' | 'cleanup'> | undefined): boolean {
  return task?.settled?.status === 'canceled' && task.cleanup === 'canceled';
}

/**
 * Whether `runId`, whose task's record is `task`, was canceled by someone, as its chat or its record
 * says it. The record says it for good, also once the chat has gone on to another run.
 */
export function wasCanceled(
  metadata: Metadata,
  runId: string,
  task: Pick<TaskRecord, 'settled' | 'cleanup'> | undefined,
): boolean {
  return isRunCanceledIn(metadata, runId) || isTaskCanceled(task);
}

/** The result `history` holds of the call, `undefined` before its run has stored one. */
function resultOf(history: ConversationHistory, callId: string) {
  return history.ids
    .map((id) => getOwn(history.messages, id)?.toolResult)
    .find((result) => result?.callId === callId);
}

function withRowSaying(
  history: ConversationHistory,
  callId: string,
  interrupted: boolean,
): ConversationHistory {
  // A decision that reached the chat first stays.
  if (resultOf(history, callId)?.outcome !== 'action_required') return history;
  const content = interrupted ? APPROVAL_INTERRUPTED_OUTCOME : APPROVAL_CANCELED_OUTCOME;
  return resolveToolResult(history, callId, { callId, outcome: 'error', content });
}

/**
 * `session` with the approvals `closing` of `runId` closed. The run's saved authority goes with the
 * last approval it holds. The started record of an answer that nobody saved stays until the row of
 * its call is here to say so ({@link withClosedRowsOf}).
 */
export function withoutCanceledApprovals(
  session: AgentSession,
  runId: string,
  closing: readonly ApprovalToClose[],
): AgentSession {
  const prefix = `approval:${runId}:`;
  let { conversationHistory } = session;
  const metadata: Record<string, JSONValue> = { ...session.metadata };
  for (const { id, interrupted } of closing) {
    for (const key of [
      'pendingApprovalOverrides',
      'pendingApprovalRounds',
      'approvalPeerRecoveryResults',
    ]) {
      const held = getOwn(metadata, key);
      if (isJsonObject(held)) metadata[key] = omitKey(held, id);
    }
    const callId = id.slice(prefix.length);
    const started = metadata['approvalResolutionStartedIds'];
    const isSaid = !interrupted || resultOf(conversationHistory, callId) !== undefined;
    if (started !== undefined && isSaid)
      metadata['approvalResolutionStartedIds'] = omitStartedRecord(started, id);
    conversationHistory = withRowSaying(conversationHistory, callId, interrupted);
  }
  if (closing.length > 0) {
    const resolved = metadata['resolvedReviewIds'];
    metadata['resolvedReviewIds'] = [
      ...new Set([...(Array.isArray(resolved) ? resolved : []), ...closing.map(({ id }) => id)]),
    ];
  }
  const authorities = metadata['lastRequestAuthorities'];
  if (isJsonObject(authorities) && approvalsHeldOf(metadata, runId).length === 0) {
    metadata['lastRequestAuthorities'] = omitKey(authorities, runId);
  }
  return { ...session, conversationHistory, metadata };
}

/**
 * `session`, which has the rows of `runId` by now, with each row that a cancel left waiting saying
 * what became of its call: what an answer that came first led to, or that the approval was closed.
 * A run stores its rows when it ends, which can be after either.
 */
export function withClosedRowsOf(session: AgentSession, runId: string): AgentSession {
  let placed = session;
  /** The calls that ended some other way, as one that ran out does: the task that goes on says how. */
  const toBeTold = new Set<string>();
  for (const [taskId, { state, outcomes }] of continuationsOf(session.metadata)) {
    if (outcomes === undefined) continue;
    if (state === 'canceled') placed = placeWaitingOutcomes(placed, taskId);
    else for (const callId of Object.keys(outcomes)) toBeTold.add(callId);
  }
  let history = placed.conversationHistory;
  let started = placed.metadata['approvalResolutionStartedIds'];
  for (const id of history.ids) {
    const result = getOwn(history.messages, id)?.toolResult;
    if (result?.outcome !== 'action_required' || toBeTold.has(result.callId)) continue;
    const reviewId = `approval:${runId}:${result.callId}`;
    if (!isClosedUnansweredIn(placed.metadata, reviewId)) continue;
    const interrupted = readApprovalResolutionStarted(started).some(
      (record) => record.id === reviewId,
    );
    if (interrupted && started !== undefined) started = omitStartedRecord(started, reviewId);
    history = withRowSaying(history, result.callId, interrupted);
  }
  if (history === placed.conversationHistory) return placed;
  return {
    ...placed,
    conversationHistory: history,
    metadata:
      started === undefined
        ? placed.metadata
        : { ...placed.metadata, approvalResolutionStartedIds: started },
  };
}
