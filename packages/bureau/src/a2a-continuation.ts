/**
 * What a session keeps of the A2A tasks whose agent goes on after a tool approval.
 *
 * A tool approval ends the run that asked for it. Once the approval is answered or expires, another
 * run continues the task in the same context. The session's metadata holds, per task, the intent to
 * continue and the runs that did ({@link TaskContinuation}). The write that records the decision or
 * the expiry also writes the call's outcome and the intent, so a host that stops at any point finds
 * either an approval still waiting or a task still owed its run.
 *
 * Everything here reads and changes a session value. Nothing here stores or starts anything.
 */
import {
  type AgentSession,
  type JSONValue,
  TOOL_TIMING_METADATA_KEY,
} from '@lostgradient/operative';
import { type ConversationHistory, getOwn, resolveToolResult } from 'conversationalist';

import { isJsonObject } from './approval-state-records';

/** The session metadata key the continuations of its A2A tasks are kept under, by task id. */
export const TASK_CONTINUATIONS_METADATA_KEY = 'taskContinuations';

/** What the agent reads as the outcome of a call whose approval nobody answered in time. */
export const APPROVAL_EXPIRED_OUTCOME = 'The approval expired before anyone answered it.';

/** What the caller reads when the run that continues its task cannot start. */
export const CONTINUATION_FAILED_MESSAGE = 'The agent could not continue this task.';

const STATES = ['owed', 'starting', 'started', 'failed', 'canceled'] as const;

/** An outcome that waits for the run to store the row it belongs in. */
export interface UnplacedOutcome {
  /** The settled result, as `resolveToolResult` takes it. */
  readonly result: JSONValue;
  /** The metadata the row gains. */
  readonly metadata: Readonly<Record<string, JSONValue>>;
}

/** Where the continuation of one A2A task stands. */
export interface TaskContinuation {
  /** The runs that continue the task, in the order they started. */
  readonly runs: readonly string[];
  /**
   * `owed`: the approvals of the task's last run are settled and the next run has not started.
   * `starting`: the last of `runs` is named and its start is not yet known to have finished.
   * `started`: the last of `runs` started. `failed`: the next run cannot start. `canceled`: the
   * caller canceled the task, so no run starts.
   */
  readonly state: (typeof STATES)[number];
  /** The process that is starting the next run, when the Bureau has a persistent store. */
  readonly process?: string | undefined;
  /** Outcomes settled while the asking run was still going, by call id. */
  readonly outcomes?: Readonly<Record<string, UnplacedOutcome>> | undefined;
}

type Metadata = Readonly<Record<string, JSONValue>>;

function outcomesOf(value: JSONValue | undefined): Record<string, UnplacedOutcome> | undefined {
  if (!isJsonObject(value)) return undefined;
  const outcomes: Array<[string, UnplacedOutcome]> = [];
  for (const [callId, entry] of Object.entries(value)) {
    if (!isJsonObject(entry) || !isJsonObject(entry['metadata'])) continue;
    if (entry['result'] === undefined) continue;
    outcomes.push([callId, { result: entry['result'], metadata: entry['metadata'] }]);
  }
  return Object.fromEntries(outcomes);
}

/** Reads one stored continuation, or `undefined` for a value that is not one. */
function parseContinuation(value: JSONValue | undefined): TaskContinuation | undefined {
  if (!isJsonObject(value)) return undefined;
  const { runs, process } = value;
  const state = STATES.find((candidate) => candidate === value['state']);
  if (state === undefined || !Array.isArray(runs)) return undefined;
  if (!runs.every((run): run is string => typeof run === 'string')) return undefined;
  const outcomes = outcomesOf(value['outcomes']);
  return {
    runs,
    state,
    ...(typeof process === 'string' ? { process } : {}),
    ...(outcomes === undefined ? {} : { outcomes }),
  };
}

/** Every continuation the session holds, by task id. */
export function continuationsOf(metadata: Metadata): ReadonlyMap<string, TaskContinuation> {
  const held = metadata[TASK_CONTINUATIONS_METADATA_KEY];
  const continuations = new Map<string, TaskContinuation>();
  if (!isJsonObject(held)) return continuations;
  for (const [taskId, value] of Object.entries(held)) {
    const continuation = parseContinuation(value);
    if (continuation !== undefined) continuations.set(taskId, continuation);
  }
  return continuations;
}

/** The last run of every task that is owed the run that continues it. */
export function owedRunsOf(metadata: Metadata): readonly string[] {
  return Array.from(continuationsOf(metadata))
    .filter(([, continuation]) => continuation.state === 'owed')
    .map(([taskId, continuation]) => lastRunOf(taskId, continuation));
}

/** The task's run that started last: the one that asks, answers or ends for it. */
export function lastRunOf(taskId: string, continuation: TaskContinuation | undefined): string {
  return continuation?.runs.at(-1) ?? taskId;
}

/** Whether the session still holds an approval of `runId` that nobody settled. */
export function holdsApprovalOf(metadata: Metadata, runId: string): boolean {
  const waiting = metadata['pendingApprovalOverrides'];
  return (
    isJsonObject(waiting) &&
    Object.keys(waiting).some((reviewId) => reviewId.startsWith(`approval:${runId}:`))
  );
}

/** The metadata that holds `continuation` for `taskId`, beside every other task's. */
export function continuationMetadata(
  metadata: Metadata,
  taskId: string,
  continuation: TaskContinuation,
): Record<string, JSONValue> {
  const held = metadata[TASK_CONTINUATIONS_METADATA_KEY];
  return {
    [TASK_CONTINUATIONS_METADATA_KEY]: {
      ...(isJsonObject(held) ? held : {}),
      [taskId]: continuation as unknown as JSONValue,
    },
  };
}

/** The session with `continuation` held for `taskId`. */
export function withContinuation(
  session: AgentSession,
  taskId: string,
  continuation: TaskContinuation,
): AgentSession {
  return {
    ...session,
    metadata: {
      ...session.metadata,
      ...continuationMetadata(session.metadata, taskId, continuation),
    },
  };
}

/** Puts `outcome` in the row that shows `callId` as waiting. `undefined` when there is none. */
function placeOutcome(
  history: ConversationHistory,
  callId: string,
  outcome: UnplacedOutcome,
): ConversationHistory | undefined {
  const row = history.ids
    .map((id) => getOwn(history.messages, id))
    .find((candidate) => candidate?.toolResult?.callId === callId);
  if (row === undefined) return undefined;
  // The time on a waiting row is the asking's, not the call's.
  const { [TOOL_TIMING_METADATA_KEY]: _asked, ...kept } = row.metadata ?? {};
  return resolveToolResult(
    history,
    callId,
    outcome.result as unknown as Parameters<typeof resolveToolResult>[2],
    { metadata: { ...kept, ...outcome.metadata } },
  );
}

/**
 * The continuation of `taskId` while `runId`, its last run, may still be continued: `undefined` for
 * a task that went on from that run already, was canceled, or could not continue.
 */
function openContinuationOf(
  session: AgentSession,
  taskId: string,
  runId: string,
): Omit<TaskContinuation, 'process'> | undefined {
  const current = continuationsOf(session.metadata).get(taskId);
  if (lastRunOf(taskId, current) !== runId) return undefined;
  if (current === undefined) return { runs: [], state: 'started' };
  if (current.state === 'canceled' || current.state === 'failed') return undefined;
  const { process: _process, ...kept } = current;
  return kept;
}

/**
 * The session with the task owed the run that continues it, once no approval of `runId` waits.
 * `session` is the one the settlement's own write is about to store, its outcome already in it.
 */
export function oweTask(session: AgentSession, taskId: string, runId: string): AgentSession {
  const current = openContinuationOf(session, taskId, runId);
  if (current === undefined || holdsApprovalOf(session.metadata, runId)) return session;
  return withContinuation(session, taskId, { ...current, state: 'owed' });
}

/** The session with the task recorded as one its agent cannot continue. */
export function failTask(session: AgentSession, taskId: string, runId: string): AgentSession {
  const current = openContinuationOf(session, taskId, runId);
  if (current === undefined) return session;
  return withContinuation(session, taskId, { ...current, state: 'failed' });
}

/** A settled approval of a task: which run asked for which call, and what came of it. */
export interface SettledCall {
  readonly taskId: string;
  readonly runId: string;
  readonly callId: string;
  readonly outcome: UnplacedOutcome;
}

/**
 * The session with a settled call's outcome in its conversation and, once no other approval of the
 * run waits, the task owed the run that continues it. `session` is the one the settlement's own
 * write is about to store, so all three land together. A run that is still going has not stored the
 * row, so its outcome is kept beside the intent until {@link placeWaitingOutcomes}.
 */
export function settleCall(session: AgentSession, settled: SettledCall): AgentSession {
  const { taskId, runId, callId, outcome } = settled;
  const history = placeOutcome(session.conversationHistory, callId, outcome);
  if (history !== undefined) {
    return oweTask({ ...session, conversationHistory: history }, taskId, runId);
  }
  const current = openContinuationOf(session, taskId, runId);
  if (current === undefined) return session;
  const outcomes = { ...current.outcomes, [callId]: outcome };
  return oweTask(withContinuation(session, taskId, { ...current, outcomes }), taskId, runId);
}

/** The session with every outcome that waited for its row put in it, or left out if none came. */
export function placeWaitingOutcomes(session: AgentSession, taskId: string): AgentSession {
  const current = continuationsOf(session.metadata).get(taskId);
  if (current?.outcomes === undefined) return session;
  const { outcomes, ...kept } = current;
  let history = session.conversationHistory;
  for (const [callId, outcome] of Object.entries(outcomes)) {
    history = placeOutcome(history, callId, outcome) ?? history;
  }
  return withContinuation({ ...session, conversationHistory: history }, taskId, kept);
}
