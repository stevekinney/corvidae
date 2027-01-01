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

import { isJsonObject, omitKey } from './approval-state-records';

/** The session metadata key the continuations of its A2A tasks are kept under, by task id. */
const TASK_CONTINUATIONS_METADATA_KEY = 'taskContinuations';

/** What the agent reads as the outcome of a call whose approval nobody answered in time. */
export const APPROVAL_EXPIRED_OUTCOME = 'The approval expired before anyone answered it.';

/** What the agent reads when an approval was answered and what came of the call was never saved. */
export const APPROVAL_INTERRUPTED_OUTCOME =
  'The approval was answered, but the host stopped before the outcome was saved. The call may have run.';

/** What the caller reads when the run that continues its task cannot start. */
export const CONTINUATION_FAILED_MESSAGE = 'The agent could not continue this task.';

/** What the caller of a first message reads when the agent did not begin on it. */
export const FIRST_RUN_DID_NOT_START_MESSAGE =
  'The agent did not start. You can send the message again.';

/** What a run that never began leaves for whoever reads it or its session, sender or not. */
export const NEXT_RUN_DID_NOT_START_MESSAGE = 'The agent did not start.';

/**
 * What was lost with a run whose launch landed unheard: it can neither be resumed nor be run again
 * without a second model call. `tool-ran` when every call the task had asked about ran and has its
 * result in the conversation, so nothing of the work itself is lost.
 */
const LOSSES = ['tool-ran', 'answer'] as const;
export type LostAnswer = (typeof LOSSES)[number];

const LOST_ANSWER_MESSAGES: Readonly<Record<LostAnswer, string>> = {
  'tool-ran':
    'The tool ran once and its result is saved, but the agent’s answer was lost. Send a new message in this conversation to go on.',
  answer: 'The agent’s answer was lost. Send a new message in this conversation to go on.',
};

/** What the caller reads when `lost` is why its task cannot go on. */
export function lostAnswerMessage(lost: LostAnswer): string {
  return LOST_ANSWER_MESSAGES[lost];
}

const STATES = ['owed', 'starting', 'started', 'failed', 'canceled'] as const;

/** An outcome that waits for the run to store the row it belongs in. */
interface UnplacedOutcome {
  /** The run that asked for the call. A record without it is of the task's last run. */
  readonly runId?: string | undefined;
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
  /**
   * The run that was named last, never began, and is off `runs` again. It added nothing to the
   * conversation, so the next run goes on from the call's result. Written with the removal itself and
   * kept until another run is named. Without it, nothing is known of such a run: the next one is told
   * in words that the call has its result.
   */
  readonly neverBegan?: string | undefined;
  /**
   * Beside `failed`: the last of `runs` was launched, and its answer is lost. Without it, a failed
   * task's next run could not start. A host that does not know the field says that of both.
   */
  readonly lost?: LostAnswer | undefined;
  /** Outcomes settled while the asking run was still going, by call id. */
  readonly outcomes?: Readonly<Record<string, UnplacedOutcome>> | undefined;
}

type Metadata = Readonly<Record<string, JSONValue>>;

function outcomesOf(value: JSONValue | undefined): Record<string, UnplacedOutcome> | undefined {
  if (!isJsonObject(value)) return undefined;
  const outcomes: Array<[string, UnplacedOutcome]> = [];
  for (const [callId, entry] of Object.entries(value)) {
    if (!isJsonObject(entry) || !isJsonObject(entry['metadata'])) continue;
    const { result, metadata, runId } = entry;
    if (result === undefined) continue;
    outcomes.push([callId, { ...(typeof runId === 'string' ? { runId } : {}), result, metadata }]);
  }
  return Object.fromEntries(outcomes);
}

/** Reads one stored continuation, or `undefined` for a value that is not one. */
function parseContinuation(value: JSONValue | undefined): TaskContinuation | undefined {
  if (!isJsonObject(value)) return undefined;
  const { runs, process, neverBegan } = value;
  const state = STATES.find((candidate) => candidate === value['state']);
  if (state === undefined || !Array.isArray(runs)) return undefined;
  if (!runs.every((run): run is string => typeof run === 'string')) return undefined;
  const outcomes = outcomesOf(value['outcomes']);
  const lost = LOSSES.find((candidate) => candidate === value['lost']);
  return {
    runs,
    state,
    ...(lost === undefined ? {} : { lost }),
    ...(typeof process === 'string' ? { process } : {}),
    ...(typeof neverBegan === 'string' ? { neverBegan } : {}),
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

/**
 * The tasks whose next run is owed or was never known to begin, each with its last run: one that is
 * owed, one whose start has not reported back, and one whose last run is still the session's running
 * one, which a host that stopped may have left before its launch.
 */
export function waitingTasksOf(metadata: Metadata): ReadonlyMap<string, string> {
  const waiting = new Map<string, string>();
  for (const [taskId, continuation] of continuationsOf(metadata)) {
    const { state, runs } = continuation;
    const runId = lastRunOf(taskId, continuation);
    const running =
      state === 'started' &&
      runs.length > 0 &&
      metadata['lastRunId'] === runId &&
      metadata['lastRunStatus'] === 'running';
    if (state === 'owed' || state === 'starting' || running) waiting.set(taskId, runId);
  }
  return waiting;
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

/** The session with nothing held for `taskId`, or `undefined` when it holds nothing. */
export function withoutContinuation(
  session: AgentSession,
  taskId: string,
): AgentSession | undefined {
  const { [TASK_CONTINUATIONS_METADATA_KEY]: held, ...metadata } = session.metadata;
  if (!isJsonObject(held) || !Object.hasOwn(held, taskId)) return undefined;
  const others = omitKey(held, taskId);
  if (Object.keys(others).length === 0) return { ...session, metadata };
  return { ...session, metadata: { ...metadata, [TASK_CONTINUATIONS_METADATA_KEY]: others } };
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

/** The session with the task recorded as canceled, so no run starts for it. */
export function withCanceledTask(session: AgentSession, taskId: string): AgentSession {
  const { runs = [], neverBegan, outcomes } = continuationsOf(session.metadata).get(taskId) ?? {};
  return withContinuation(session, taskId, {
    runs,
    state: 'canceled',
    // A record that this run still has ends as the task does.
    ...(neverBegan === undefined ? {} : { neverBegan }),
    // What a call came to while its run was going belongs in the chat once its row is there.
    ...(outcomes === undefined ? {} : { outcomes }),
  });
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

/**
 * The session with the task owed nothing after `runId`, its last run, which ended it by failing or
 * by being canceled. `undefined` when the task is not owed a run, or has gone on.
 */
export function closeOwedTask(
  session: AgentSession,
  taskId: string,
  runId: string,
): AgentSession | undefined {
  const current = continuationsOf(session.metadata).get(taskId);
  if (current?.state !== 'owed' || lastRunOf(taskId, current) !== runId) return undefined;
  return withContinuation(session, taskId, { runs: current.runs, state: 'started' });
}

/** The session with the task recorded as one its agent cannot continue. */
export function failTask(session: AgentSession, taskId: string, runId: string): AgentSession {
  const current = openContinuationOf(session, taskId, runId);
  if (current === undefined) return session;
  return withContinuation(session, taskId, { ...current, state: 'failed' });
}

/** What is lost with the last run of `taskId`, which continues the one before it. */
export function lostAnswerOf(session: AgentSession, taskId: string): LostAnswer {
  const continuation = continuationsOf(session.metadata).get(taskId);
  const asked = [taskId, ...(continuation?.runs ?? [])].at(-2) ?? taskId;
  const prefix = `approval:${asked}:`;
  const resolved = session.metadata['resolvedReviewIds'];
  const callIds = (Array.isArray(resolved) ? resolved : [])
    .filter((id): id is string => typeof id === 'string' && id.startsWith(prefix))
    .map((id) => id.slice(prefix.length));
  const { ids, messages } = session.conversationHistory;
  const results = new Map(
    ids.flatMap((id) => {
      const result = getOwn(messages, id)?.toolResult;
      return result === undefined ? [] : [[result.callId, result.outcome] as const];
    }),
  );
  const ran = callIds.length > 0 && callIds.every((callId) => results.get(callId) === 'success');
  return ran ? 'tool-ran' : 'answer';
}

/**
 * The session with the task ended at `runId`, its last run, whose answer is lost. The run stays the
 * task's, and the conversation is free for the next message.
 */
export function loseAnswer(session: AgentSession, taskId: string, runId: string): AgentSession {
  const current = openContinuationOf(session, taskId, runId);
  if (current === undefined) return session;
  const lost = lostAnswerOf(session, taskId);
  const { metadata } = session;
  const going = metadata['lastRunId'] === runId && metadata['lastRunStatus'] === 'running';
  const ended = going
    ? {
        ...metadata,
        lastRunStatus: 'error',
        lastFinishReason: 'error',
        lastError: lostAnswerMessage(lost),
      }
    : metadata;
  return withContinuation({ ...session, metadata: ended }, taskId, {
    ...current,
    state: 'failed',
    lost,
  });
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
  const latest = continuationsOf(session.metadata).get(taskId);
  // Nothing goes on after a cancel, but the call ran all the same, and its row can still come.
  const canceled =
    latest?.state === 'canceled' && lastRunOf(taskId, latest) === runId ? latest : undefined;
  const current = canceled ?? openContinuationOf(session, taskId, runId);
  if (current === undefined) return session;
  const outcomes = { ...current.outcomes, [callId]: { ...outcome, runId } };
  return oweTask(withContinuation(session, taskId, { ...current, outcomes }), taskId, runId);
}

/**
 * The session with every outcome that waited for its row put in it. One whose row never came stays
 * on the continuation until the next run has started, which reads it from {@link unplacedOutcomesOf}.
 */
export function placeWaitingOutcomes(session: AgentSession, taskId: string): AgentSession {
  const current = continuationsOf(session.metadata).get(taskId);
  if (current?.outcomes === undefined) return session;
  let history = session.conversationHistory;
  const waiting: Array<[string, UnplacedOutcome]> = [];
  for (const [callId, outcome] of outcomesOfLastRun(taskId, current)) {
    const placed = placeOutcome(history, callId, outcome);
    if (placed === undefined) waiting.push([callId, outcome]);
    else history = placed;
  }
  return withContinuation(
    { ...session, conversationHistory: history },
    taskId,
    withOutcomes(current, waiting),
  );
}

/** The outcomes of the task's last run that wait for their rows. An earlier run's were told. */
function outcomesOfLastRun(
  taskId: string,
  continuation: TaskContinuation,
): Array<[string, UnplacedOutcome]> {
  const lastRunId = lastRunOf(taskId, continuation);
  return Object.entries(continuation.outcomes ?? {}).filter(
    ([, { runId = lastRunId }]) => runId === lastRunId,
  );
}

function withOutcomes(
  { outcomes: _outcomes, ...kept }: TaskContinuation,
  outcomes: ReadonlyArray<[string, UnplacedOutcome]>,
): TaskContinuation {
  return outcomes.length === 0 ? kept : { ...kept, outcomes: Object.fromEntries(outcomes) };
}

/** What came of the calls whose rows the conversation does not hold, as the agent reads it. */
export function unplacedOutcomesOf(session: AgentSession, taskId: string): readonly string[] {
  const current = continuationsOf(session.metadata).get(taskId);
  if (current === undefined) return [];
  return outcomesOfLastRun(taskId, current).map(([, { result }]) => {
    const content = isJsonObject(result) ? result['content'] : result;
    return typeof content === 'string' ? content : JSON.stringify(content ?? result);
  });
}

/** The continuation once its last run has started: nobody is starting it, and it was told all. */
export function startedContinuation(
  taskId: string,
  { process: _process, neverBegan: _neverBegan, ...continuation }: TaskContinuation,
): TaskContinuation {
  // An outcome that names no run is of the run that asked, which this one continues.
  const named = Object.entries(continuation.outcomes ?? {}).filter(
    ([, { runId }]) => runId === lastRunOf(taskId, continuation),
  );
  return { ...withOutcomes(continuation, named), state: 'started' };
}
