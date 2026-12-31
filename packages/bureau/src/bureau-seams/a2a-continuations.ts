/**
 * Starts the run that continues an A2A task once the approvals of its last run are settled.
 *
 * The intent to continue is a session's ({@link TaskContinuation}), written with the decision or the
 * expiry itself. This is what acts on it, and it acts on nothing else: it is told that a task may be
 * owed a run ({@link TaskContinuations.continueTask}), that a run of a context ended, that the
 * process's lease was renewed, or, at boot, what each session holds, and each time it reads the
 * session again and decides from that.
 *
 * One run continues a task because three things agree: contexts are taken one at a time here; a
 * process puts its id on the intent, by compare-and-swap, so another one leaves it alone while that
 * process lives; and the run starts through the chat's own continuation, under the one command id
 * that names the run it continues, saving itself on the intent in the write that starts it.
 */
import type { AgentSession } from '@lostgradient/operative';
import type { WorkflowStatus } from '@lostgradient/weft';
import { getOwn } from 'conversationalist';

import {
  closeOwedTask,
  continuationMetadata,
  continuationsOf,
  failTask,
  holdsApprovalOf,
  FIRST_RUN_DID_NOT_START_MESSAGE,
  lastRunOf,
  loseAnswer,
  lostAnswerMessage,
  lostAnswerOf,
  oweTask,
  placeWaitingOutcomes,
  startedContinuation,
  type TaskContinuation,
  unplacedOutcomesOf,
  waitingTasksOf,
  withContinuation,
  withoutContinuation,
} from '../a2a-continuation';
import type { AgentDefinitions } from '../agent-catalog';
import { detachBestEffortPromise } from '../bureau-construction-support';
import { BureauError, isStoreUnavailable, RunStartStoreUnavailableError } from '../bureau-errors';
import type { TaskHandle } from '../bureau-types/tasks';
import {
  ContinuationOutcomeNotWrittenError,
  reviewContinuationCommandId,
  startContinuationFrom,
} from '../http/review-continuation';
import type { InternalTaskStart } from '../run-request-validation';
import { serializeUnknownError } from '../serialization';
import { TASK_OWNER_LOST_FINISH_REASON, type TaskRecord } from '../task-registry';
import { RunCreationReceiptUnrecordedError } from '../command-ledger';
import type { WeftTaskStart } from '../tasks/engine-tasks';
import type { BureauCore } from './core';
import { createRunLaunches, type RunLaunches } from '../run-launches';

/** The callables the continuations read from elsewhere in `constructBureau`. */
export interface TaskContinuationPeers {
  /** The Bureau's own task start. */
  readonly startTask: WeftTaskStart;
  /** Aborts a task's run. */
  readonly abortTask: (runId: string, reason?: string) => void;
  /** Closes the approvals a run waits on and cancels it. Answers whether any waited. */
  readonly closeRunApprovals: (runId: string) => Promise<boolean>;
  /** Keeps the pass that sweeps expired reviews coming while a task waits for its run. */
  readonly ensureLazyExpirySweep: () => void;
  /** Resolves once the session holds the run's end. */
  readonly whenRunRecorded: (runId: string) => Promise<void>;
  /** The run's durable workflow; `null` when the engine holds none. */
  readonly getDurableRun: (
    runId: string,
  ) => Promise<{ readonly status: WorkflowStatus; readonly startedAt?: number } | null | undefined>;
  /** Cancels a run a stopped process prepared and never launched, unless a live one holds it. */
  readonly cancelPreparedRun: (runId: string) => Promise<void>;
  /** Records how a run ended from its durable workflow, when that has ended. */
  readonly settleFromWorkflow: (runId: string) => Promise<void>;
}

/** Where a task stands, as its session records it. */
export interface TaskStanding {
  /** `undefined` for a task no approval ever ended a run of. */
  readonly continuation: TaskContinuation | undefined;
  /** The task's run that started last. */
  readonly lastRunId: string;
  /** Whether an approval of that run still waits. */
  readonly held: boolean;
}

/** The continuations of a Bureau's A2A tasks. */
export interface TaskContinuations {
  /** Looks at a task whose approvals may be settled. Returns at once. */
  readonly continueTask: (contextId: string, taskId: string) => void;
  /** Looks at the A2A task of a run that ended here and whose end the store refused, until it is written. */
  readonly noteUnrecordedEnd: (runId: string) => Promise<void>;
  /**
   * Looks again at every task known to be owed a run. Called when any run ends, since the run may
   * have been the one of the context that was in the way or have held the last place a limit gives;
   * when the process's lease is renewed; and by every pass that sweeps expired reviews.
   */
  lookAgain(): void;
  /** Whether a task is known here that is owed a run, or whose run may not have launched. */
  readonly owesRuns: () => boolean;
  /** The launches of this Bureau's durable runs. */
  readonly launches: Pick<RunLaunches, 'observe' | 'isOpen' | 'over' | 'whenLaunched'>;
  /**
   * What the caller reads of `runId`, whose workflow reads canceled, when nobody canceled its task:
   * the launch failed. `undefined` when somebody did, or the task goes on without the run.
   */
  readonly failureOfCanceledRun: (
    runId: string,
    startedAt: number | undefined,
  ) => Promise<string | undefined>;
  /** Notes the tasks of a stored session that wait for a run, for the next {@link lookAgain}. */
  readonly takeUp: (session: Pick<AgentSession, 'id' | 'metadata'>) => void;
  /** Takes up what a stopped process left on `session`. Called once per session, at boot. */
  restore(session: Pick<AgentSession, 'id' | 'metadata'>): void;
  /** Where `taskId` stands. */
  standingOf(contextId: string, taskId: string): Promise<TaskStanding>;
  /**
   * What the task that `record`'s run continues says of it: `'starting'` while the run is named and
   * its start is not known to have finished, or is off the task because it never began and its record
   * is still to be removed; `'canceled'` when it is such a run, or the last one, of a canceled task;
   * and `undefined` otherwise. An external agent's run has no workflow that would say whether it
   * began, so while its task names it, it is never `'starting'`.
   */
  stateOfRun(record: TaskRecord): Promise<'starting' | 'canceled' | undefined>;
  /** Records that the agent cannot go on after `runId`. */
  readonly fail: (contextId: string, taskId: string, runId: string) => Promise<void>;
  /**
   * Records that the task was canceled, so no further run continues it, and answers the run that is
   * to be stopped. A task on its first run, which nothing holds, is canceled as that run is, so
   * nothing is recorded here and `canceled` is false.
   */
  cancel(
    contextId: string,
    taskId: string,
  ): Promise<{ readonly lastRunId: string; readonly canceled: boolean }>;
  /** {@link cancel} for the A2A task `runId` belongs to, when it belongs to one. */
  readonly endTaskOf: (runId: string) => Promise<void>;
  /** Whether the A2A task `runId` belongs to is recorded as canceled. */
  isCanceled(runId: string): Promise<boolean>;
  /**
   * Lets go of what is kept for an A2A task when the run `removed` was the one it began with, which
   * is what the task is known by.
   */
  readonly release: (
    removed: Pick<TaskRecord, 'taskId' | 'contextId' | 'a2aTask'>,
  ) => Promise<void>;
  /** Closes the approvals `runId` waits on, and answers whether any waited. */
  closeApprovals(runId: string): Promise<boolean>;
  /**
   * Continues the task now and answers the run that went on from `runId`, or `undefined` when none
   * has yet. A chat that decided the task's approval follows this run and starts none of its own.
   */
  runAfter(contextId: string, taskId: string, runId: string): Promise<string | undefined>;
  /** The run that continues the task, once this process has started one or read of it. */
  currentRunOf(taskId: string): string | undefined;
  /** Calls `listener` when a task's continuation changes. Returns its unsubscribe. */
  onChanged(taskId: string, listener: () => void): () => void;
  /** Resolves once nothing is being decided here. */
  readonly idle: () => Promise<void>;
}

/** The task cannot be continued yet, and something that is still to happen says when to look again. */
class ContinuationNotYetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContinuationNotYetError';
  }
}

/**
 * What became of a named run. `'began'`: it is the task's. `'lost'`: it is the task's, launched, and
 * was canceled though nobody canceled the task, so its answer is lost. `'neverBegan'`: no step of it
 * was taken and none can be. `'stopped'`: it answers nothing for the task, and may have taken a
 * step. The last two are taken off the task. `undefined`: not known yet.
 */
type StartOutcome = 'began' | 'lost' | 'neverBegan' | 'stopped' | undefined;

/**
 * What the workflow of a run whose task is not canceled says of it. One that was canceled ahead of
 * its launch never launches. One that was canceled after it had begun may have called the model.
 */
function outcomeOfWorkflow(workflow: {
  readonly status: string;
  readonly startedAt?: number;
}): 'began' | 'lost' | 'neverBegan' {
  if (workflow.status !== 'cancelled') return 'began';
  return workflow.startedAt === undefined ? 'neverBegan' : 'lost';
}

/**
 * Whether a start was refused by something that passes, so the task stays owed its run. A store
 * that could not record the receipt of a launched run is no such refusal: that run began.
 */
function passes(error: unknown): boolean {
  if (error instanceof RunCreationReceiptUnrecordedError) return false;
  return (
    error instanceof ContinuationNotYetError ||
    error instanceof ContinuationOutcomeNotWrittenError ||
    (error instanceof BureauError && error.code === 'RATE_LIMITED') ||
    isStoreUnavailable(error)
  );
}

/**
 * Whether a settled run that has no workflow stopped with its process before one was prepared for
 * it. An external agent's run never has a workflow, so its record says nothing of the kind.
 */
function endedBeforeItsWorkflow(record: TaskRecord | undefined): boolean {
  return (
    record?.settled?.finishReason === TASK_OWNER_LOST_FINISH_REASON && record.external !== true
  );
}

/**
 * Whether the conversation ends in what `runId` is to answer: a settled call, or a message. A run
 * that never launched after it adds nothing to the conversation.
 */
function endsInAnAnswerableRow(
  session: AgentSession,
  runId: string,
  neverLaunched: string | undefined,
): boolean {
  const latest = session.metadata['lastRunId'];
  if (latest !== runId && (latest === undefined || latest !== neverLaunched)) return false;
  const { ids, messages } = session.conversationHistory;
  const lastId = ids.at(-1);
  const last = lastId === undefined ? undefined : getOwn(messages, lastId);
  if (last?.role === 'user') return true;
  return last?.toolResult !== undefined && last.toolResult.outcome !== 'action_required';
}

/**
 * What the agent reads when other turns of the context came after the call it asked about, or when
 * the conversation holds no row for what came of it: then `outcomes` says it here.
 */
function reminderOf(record: TaskRecord, outcomes: readonly string[]): string {
  const request = record.history.find((message) => message.role === 'user')?.text ?? '';
  const settled = ['A tool call you made earlier has its result.', ...outcomes].join('\n\n');
  return request === ''
    ? `${settled} Go on with the request it was for.`
    : `${settled} Go on with the request it was for:\n\n${request}`;
}

/** Builds the continuations of one Bureau. Synchronous, and registers nothing. */
export function createTaskContinuations<D extends AgentDefinitions>(
  core: BureauCore<D>,
  peers: TaskContinuationPeers,
): TaskContinuations {
  const { runtime, runtimeServices, diagnose } = core;
  /**
   * The contexts that hold, or may hold, a task owed a run, with those tasks and how often each was
   * noted. A look that is done takes off only the note it began with, so one that came since stays.
   */
  const owed = new Map<string, Map<string, number>>();
  /** The work in hand per context: one look at a time. */
  const working = new Map<string, Promise<void>>();
  const listeners = new Map<string, Set<() => void>>();
  /** The run that continues each task this process started or read one of. */
  const currentRuns = new Map<string, string>();
  /**
   * What the start of a named run threw here, by run id, until it is known whether the run began.
   * The run may be going all the same: the error can come from a write that follows its launch.
   */
  const failedStarts = new Map<string, unknown>();
  /** Runs that are off their tasks, whose records are still to be removed. */
  const leftRecords = new Set<string>();
  const launches = createRunLaunches<D>(core, {
    getDurableRun: (runId) => peers.getDurableRun(runId),
    ensureLazyExpirySweep: () => peers.ensureLazyExpirySweep(),
    async claimOnNextRun(contextId, taskId, runId) {
      const session = await runtime.sessionStore?.load(contextId);
      const continuation =
        session === undefined ? undefined : continuationsOf(session.metadata).get(taskId);
      if (session === undefined || continuation === undefined) return 'elsewhere';
      if (lastRunOf(taskId, continuation) !== runId) return 'elsewhere';
      if (continuation.state === 'canceled') return 'canceled';
      const { process } = continuation;
      if (process !== undefined && process !== core.processLease.processId) return 'elsewhere';
      return { lost: lostAnswerOf(session, taskId) };
    },
    onDecided({ runId, contextId, a2aTask }) {
      // A task is noted for as long as its start is not known to have launched, or is canceled.
      if (a2aTask !== undefined && owed.get(contextId)?.has(a2aTask) === true) look(contextId);
      else launches.forget(runId);
    },
  });

  /** Removes the record of every run that is off its task, or throws, for the next look to go on. */
  async function removeLeftRecords(): Promise<void> {
    for (const runId of leftRecords) {
      await core.tasks.remove(runId);
      leftRecords.delete(runId);
    }
  }

  /**
   * Gives up the command that continues `answered`, when it is `offTheTask`'s or no run of it is
   * known. For the process that holds the intent: another one may be starting a run under it.
   */
  async function abandonCommand(
    { taskId, contextId, owner, agentName }: TaskRecord,
    offTheTask: string | undefined,
  ): Promise<void> {
    if (agentName === null || agentName === undefined) return;
    const requestId = reviewContinuationCommandId(contextId, taskId);
    await core.runCreationLedger?.abandon({ callerId: owner, agentName, requestId }, offTheTask);
  }

  /** Whether what refused a start passes, so the task stays owed its run. */
  const triedAgain = (error: unknown): boolean => passes(error) || core.runAdmissionClosed;

  const report = (taskId: string, error: unknown): void =>
    diagnose({
      level: 'error',
      scope: 'a2a-continuation',
      message: `[bureau] Could not continue A2A task "${taskId}": ${serializeUnknownError(error)}`,
      cause: error,
    });

  function announce(taskId: string): void {
    for (const listener of listeners.get(taskId) ?? []) listener();
  }

  function forget(contextId: string, taskId: string): void {
    const tasks = owed.get(contextId);
    tasks?.delete(taskId);
    if (tasks?.size === 0) owed.delete(contextId);
  }

  /** Changes a task's continuation by compare-and-swap. `undefined` from `change` changes nothing. */
  async function amend(
    contextId: string,
    change: (session: AgentSession) => AgentSession | undefined | Promise<AgentSession | undefined>,
  ): Promise<AgentSession | undefined> {
    return runtime.sessionStore?.update(contextId, (current) =>
      current === undefined ? undefined : change(current),
    );
  }

  /** The task's continuation as the store holds it. */
  async function storedContinuation(
    contextId: string,
    taskId: string,
  ): Promise<TaskContinuation | undefined> {
    const session = await runtime.sessionStore?.load(contextId);
    return session === undefined ? undefined : continuationsOf(session.metadata).get(taskId);
  }

  /** Whether the run has ended here and its record does not say so, as a refused write leaves it. */
  function lacksItsEnd(record: TaskRecord | undefined): boolean {
    if (record === undefined || record.settled !== undefined) return false;
    const status = core.store.getRun(record.taskId)?.status;
    return status !== undefined && status !== 'running';
  }

  /**
   * The run's record, with the end its workflow came to written when the record lacks it: a store
   * that refused that write once would leave the run going for ever. The process that ran it
   * writes it, or any other once that one is gone. A record without an end is of a run still going.
   */
  async function recordOfRun(runId: string): Promise<TaskRecord | undefined> {
    const record = await core.tasks.record(runId);
    if (record === undefined || record.settled !== undefined) return record;
    const here = core.store.getRun(runId);
    if (here?.status === 'running') return record;
    const { ownerProcess } = record;
    if (
      here === undefined &&
      ownerProcess !== undefined &&
      ownerProcess !== core.processLease.processId &&
      (await core.processLease.isLive(ownerProcess))
    ) {
      return record;
    }
    // The run's own write of its end says more, so one under way goes first.
    await core.tasks.settlementWritten(runId);
    const written = await core.tasks.record(runId);
    if (written === undefined || written.settled !== undefined) return written;
    await peers.whenRunRecorded(runId).catch(() => undefined);
    await peers.settleFromWorkflow(runId);
    return core.tasks.record(runId);
  }

  /** Whether another process is starting the task's next run and is still there to finish. */
  async function startsElsewhere(continuation: TaskContinuation): Promise<boolean> {
    const { process } = continuation;
    if (process === undefined || process === core.processLease.processId) return false;
    return core.processLease.isLive(process);
  }

  /** Whether the process that prepared the run's workflow has stopped and left it to be launched. */
  async function wasLeftPrepared(
    continuation: TaskContinuation,
    record: TaskRecord | undefined,
  ): Promise<boolean> {
    const mine = core.processLease.processId;
    // An intent this process took over says who acts on it now, not who prepared the run.
    const preparer =
      continuation.process === undefined || continuation.process === mine
        ? record?.ownerProcess
        : continuation.process;
    if (preparer === undefined || preparer === mine) return false;
    return !(await core.processLease.isLive(preparer));
  }

  /** What became of a run whose start failed here. The start is over, so no launch is to come. */
  async function outcomeOfFailedStart(
    runId: string,
    record: TaskRecord | undefined,
  ): Promise<StartOutcome> {
    // Run creation stops a run whose receipt it could not record. Until that run has ended, it may
    // still answer, and one that was stopped answers nothing.
    const unrecorded = failedStarts.get(runId) instanceof RunCreationReceiptUnrecordedError;
    if (unrecorded && record?.settled === undefined) return undefined;
    if (unrecorded && record?.settled?.status !== 'canceled') return 'began';
    if (core.store.getRun(runId)?.status === 'running') return 'began';
    let workflow = await peers.getDurableRun(runId);
    if (workflow?.status === 'pending') {
      await peers.cancelPreparedRun(runId);
      workflow = await peers.getDurableRun(runId);
      if (workflow?.status === 'pending') return undefined;
    }
    if (unrecorded) {
      const unlaunched =
        workflow !== null && workflow !== undefined && outcomeOfWorkflow(workflow) === 'neverBegan';
      return unlaunched ? 'neverBegan' : 'stopped';
    }
    if (workflow !== null && workflow !== undefined) return outcomeOfWorkflow(workflow);
    // A start its store refused throws only before the launch, so without a workflow the run never
    // had one: its record is settled as failed because the workflow could not be prepared. An
    // external agent's run never has a workflow, so there the record alone says.
    if (
      workflow === null &&
      record?.external !== true &&
      failedStarts.get(runId) instanceof RunStartStoreUnavailableError
    ) {
      return 'neverBegan';
    }
    if (record?.settled !== undefined) return 'began';
    if (record?.external === true) return 'stopped';
    if (workflow === null) return 'neverBegan';
    // No workflow can say, so only a run that was never registered here is known to have taken no
    // step.
    return core.store.getRun(runId) === undefined ? 'neverBegan' : 'stopped';
  }

  /** What became of a run whose start never reported back. */
  async function outcomeOfUnreportedStart(
    continuation: TaskContinuation,
    runId: string,
    record: TaskRecord | undefined,
  ): Promise<StartOutcome> {
    const settled = record?.settled;
    const started = continuation.state === 'started';
    if (launches.hasLaunched(runId)) return started ? undefined : 'began';
    // It ended here ahead of its launch for a reason of its own, as a hook that refuses it does.
    if (launches.endedUnlaunched(runId)) return started ? undefined : 'began';
    // A run recorded as started had its workflow. It is doubted only when that was canceled, as
    // recovery cancels one that was prepared and never launched, or still waits for its launch.
    if (started && settled !== undefined && settled.status !== 'canceled') return undefined;
    let workflow = await peers.getDurableRun(runId);
    if (started && settled === undefined && workflow?.status !== 'pending') return undefined;
    if (workflow?.status === 'pending' && (await wasLeftPrepared(continuation, record))) {
      await peers.cancelPreparedRun(runId);
      workflow = await peers.getDurableRun(runId);
    }
    // Unread, or still being prepared: looked at again.
    if (workflow === undefined || workflow?.status === 'pending') return undefined;
    if (workflow !== null) {
      const outcome = outcomeOfWorkflow(workflow);
      // Its launch was heard of, so what canceled it since is how it ended.
      return started && outcome === 'lost' ? 'began' : outcome;
    }
    if (settled !== undefined && !endedBeforeItsWorkflow(record)) return 'began';
    // An external agent's run has no workflow, so nothing says that it took no step.
    return record?.external === true ? 'stopped' : 'neverBegan';
  }

  /**
   * Takes over the intent of a process that stopped while it was starting a run, by
   * compare-and-swap. A process that only stalled finds the intent gone when it is about to launch
   * the run, and does not (`assertStarting`), so what is read of the run from here on stays so.
   */
  async function takeOverStart(
    contextId: string,
    taskId: string,
    continuation: TaskContinuation,
  ): Promise<TaskContinuation | undefined> {
    const mine = core.processLease.processId;
    if (mine === undefined || continuation.process === mine) return continuation;
    const runId = lastRunOf(taskId, continuation);
    let taken: TaskContinuation | undefined;
    await amend(contextId, (current) => {
      taken = undefined;
      const latest = continuationsOf(current.metadata).get(taskId);
      if (latest?.state !== 'starting' || lastRunOf(taskId, latest) !== runId) return undefined;
      if (latest.process !== continuation.process) return undefined;
      taken = { ...latest, process: mine };
      return withContinuation(current, taskId, taken);
    });
    return taken;
  }

  /**
   * What became of a named run, and the one place that says so. The run is named on the intent by
   * the write that starts it, so it is either the task's run, or one that never began: then the
   * task is owed its run again, or has failed when what refused the start does not pass.
   */
  async function settleStart(
    contextId: string,
    taskId: string,
    continuation: TaskContinuation,
  ): Promise<void> {
    const runId = lastRunOf(taskId, continuation);
    // Until its launch is decided, the run may be going, or may never have begun.
    if (launches.isOpen(runId)) return;
    const unlaunched = launches.failureOf(runId);
    if (unlaunched !== undefined) {
      failedStarts.set(
        runId,
        unlaunched.passes
          ? new ContinuationNotYetError('The task’s next run did not launch.')
          : unlaunched.error,
      );
    }
    let record = await recordOfRun(runId);
    const failedHere = failedStarts.has(runId);
    const failure = failedStarts.get(runId);
    let outcome = failedHere
      ? await outcomeOfFailedStart(runId, record)
      : await outcomeOfUnreportedStart(continuation, runId, record);
    if (outcome === undefined) return;
    if (outcome !== 'began' && !failedHere && continuation.state === 'starting') {
      const mine = await takeOverStart(contextId, taskId, continuation);
      if (mine === undefined) return;
      // The other process may have launched the run up to the moment its intent was taken over.
      record = await recordOfRun(runId);
      outcome = await outcomeOfUnreportedStart(mine, runId, record);
      if (outcome === undefined) return;
    }
    let takenOff = false;
    await amend(contextId, async (current) => {
      takenOff = false;
      const latest = continuationsOf(current.metadata).get(taskId);
      if (latest === undefined || lastRunOf(taskId, latest) !== runId) return undefined;
      if (latest.state !== 'starting' && latest.state !== 'started') return undefined;
      if (outcome === 'began') {
        return withContinuation(current, taskId, startedContinuation(taskId, latest));
      }
      // Whoever took the intent over since then says what became of the run.
      if (latest.process !== undefined && latest.process !== core.processLease.processId) {
        return undefined;
      }
      if (outcome === 'lost') return loseAnswer(current, taskId, runId);
      takenOff = true;
      const back = withoutRun(current, taskId, latest, runId, outcome === 'neverBegan');
      const answered = lastRunOf(taskId, continuationsOf(back.metadata).get(taskId));
      if (outcome === 'stopped') {
        // The task does not say of this run that its command may be used again, so it is given up
        // here, while no other run can have been started under it.
        const asked = await core.tasks.record(answered);
        if (asked !== undefined) await abandonCommand(asked, runId);
      }
      if (!failedHere || triedAgain(failure)) return back;
      return failTask(back, taskId, answered);
    });
    failedStarts.delete(runId);
    launches.forget(runId);
    // Whatever its record says ended it, a run that is off the task is none of its runs.
    if (takenOff) leftRecords.add(runId);
    await removeLeftRecords();
    announce(taskId);
  }

  function withoutProcess(continuation: TaskContinuation): TaskContinuation {
    const { process: _process, ...kept } = continuation;
    return kept;
  }

  /** The session with a run taken off the task, which is owed one again. */
  function withoutRun(
    session: AgentSession,
    taskId: string,
    continuation: TaskContinuation,
    runId: string,
    neverBegan: boolean,
  ): AgentSession {
    const metadata =
      session.metadata['lastRunId'] === runId && session.metadata['lastRunStatus'] === 'running'
        ? { ...session.metadata, lastRunStatus: 'aborted' }
        : session.metadata;
    return withContinuation({ ...session, metadata }, taskId, {
      ...withoutProcess(continuation),
      runs: continuation.runs.filter((run) => run !== runId),
      state: 'owed',
      ...(neverBegan ? { neverBegan: runId } : {}),
    });
  }

  /** Whether a run of the context other than those in `except` is still going. */
  async function anotherRunIsActive(session: AgentSession, except: string): Promise<boolean> {
    const runIds = await core.tasks.taskIdsOfContext(session.id, session.incarnation);
    for (const runId of runIds) {
      if (runId === except) continue;
      const record = await recordOfRun(runId);
      if (record !== undefined && record.settled === undefined) return true;
    }
    return false;
  }

  /** Looks at one task once. Resolves whether it is worth looking at again. */
  async function advance(contextId: string, taskId: string): Promise<boolean> {
    const store = runtime.sessionStore;
    if (store === undefined || core.runAdmissionClosed) return true;
    await removeLeftRecords();
    let session = await store.load(contextId);
    if (session === undefined) return false;
    let continuation = continuationsOf(session.metadata).get(taskId);
    if (continuation === undefined) return false;
    if (continuation.state === 'canceled') {
      stopCanceled(taskId, continuation);
      return false;
    }
    if (continuation.state === 'starting' || continuation.state === 'started') {
      if (continuation.runs.length === 0) return false;
      if (await startsElsewhere(continuation)) return true;
      await settleStart(contextId, taskId, continuation);
      session = await store.load(contextId);
      continuation =
        session === undefined ? undefined : continuationsOf(session.metadata).get(taskId);
      if (session === undefined || continuation === undefined) return false;
      if (continuation.state === 'starting') return true;
    }
    const lastRunId = lastRunOf(taskId, continuation);
    // Read ahead of leaving anything to another process: only this one may have seen it end.
    const last = await recordOfRun(lastRunId);
    if (continuation.state !== 'owed') return lacksItsEnd(last);
    if (await startsElsewhere(continuation)) return true;

    // The host that took the run off may have stopped ahead of removing its record.
    if (continuation.neverBegan !== undefined) leftRecords.add(continuation.neverBegan);
    await removeLeftRecords();
    if (last === undefined) return false;
    if (last.settled === undefined) return true;
    // A run that failed or was canceled after its call was settled ends the task as it is, so
    // nothing is owed, and the task's runs are kept no longer than any other's.
    if (last.settled.status !== 'completed') {
      await amend(contextId, (current) => closeOwedTask(current, taskId, lastRunId));
      return false;
    }
    // Its rows are in the session once its end is; a run whose end is another's to save has none here.
    await peers.whenRunRecorded(lastRunId).catch(() => undefined);
    if (await anotherRunIsActive(session, lastRunId)) return true;

    // The intent is this process's to act on, or somebody else took it first.
    const mine = core.processLease.processId;
    let taken = false;
    session = await amend(contextId, (current) => {
      taken = false;
      const latest = continuationsOf(current.metadata).get(taskId);
      if (latest?.state !== 'owed' || lastRunOf(taskId, latest) !== lastRunId) return undefined;
      if (latest.process !== continuation.process && latest.process !== mine) return undefined;
      if (holdsApprovalOf(current.metadata, lastRunId)) return undefined;
      taken = true;
      return placeWaitingOutcomes(
        withContinuation(current, taskId, {
          ...withoutProcess(latest),
          ...(mine === undefined ? {} : { process: mine }),
        }),
        taskId,
      );
    });
    if (!taken || session === undefined) return true;

    let startedRunId: string | undefined;
    try {
      return await start(session, taskId, last, (runId) => {
        startedRunId = runId;
      });
    } catch (error) {
      const again = triedAgain(error);
      if (!again) report(taskId, error);
      if (startedRunId !== undefined) failedStarts.set(startedRunId, error);
      const kept = await storedContinuation(contextId, taskId);
      if (kept === undefined) {
        if (startedRunId !== undefined) failedStarts.delete(startedRunId);
        return false;
      }
      // Named by what the session holds, not by the error: a run on the task may be going.
      if (startedRunId !== undefined && lastRunOf(taskId, kept) === startedRunId) {
        if (kept.state === 'canceled') {
          stopCanceled(taskId, kept);
          return false;
        }
        await settleStart(contextId, taskId, kept);
        const after = await storedContinuation(contextId, taskId);
        return after?.state === 'starting' || after?.state === 'owed';
      }
      if (startedRunId !== undefined) failedStarts.delete(startedRunId);
      let given = true;
      await amend(contextId, (current) => {
        given = true;
        const latest = continuationsOf(current.metadata).get(taskId);
        if (latest === undefined || latest.state === 'canceled') return undefined;
        // What refused the start here says nothing of the task once another process goes on with it.
        given = latest.process === mine;
        if (!given) return undefined;
        return again
          ? oweTask(current, taskId, lastRunId)
          : failTask(oweTask(current, taskId, lastRunId), taskId, lastRunId);
      });
      announce(taskId);
      return again || !given;
    }
  }

  /** Stops the run of a canceled task that began while the task was being canceled. */
  function stopCanceled(taskId: string, continuation: TaskContinuation): void {
    if (continuation.runs.length === 0) return;
    const runId = lastRunOf(taskId, continuation);
    failedStarts.delete(runId);
    peers.abortTask(runId, 'The task was canceled');
  }

  /**
   * Starts the run that answers `last`, and records that it did once it has launched. Resolves
   * whether that is still to come: the launch follows the start, and is a write that can fail.
   */
  async function start(
    session: AgentSession,
    taskId: string,
    last: TaskRecord,
    onNamed: (runId: string) => void,
  ): Promise<boolean> {
    const contextId = session.id;
    const mine = core.processLease.processId;
    const neverBegan = continuationsOf(session.metadata).get(taskId)?.neverBegan;
    const { agentName } = last;
    if (agentName === null || agentName === undefined) {
      throw new BureauError('The run names no agent to continue the task as.', 'NOT_FOUND');
    }
    await abandonCommand(last, neverBegan);
    const lastRunIdAtStart = session.metadata['lastRunId'];
    const first = (await core.tasks.record(taskId)) ?? last;
    // The run launches only while the start is this process's: one that took it over has read that
    // the run never began, and starts another.
    const assertStarting = async (runId: string): Promise<void> => {
      const current = await runtime.sessionStore?.load(contextId);
      const latest =
        current === undefined ? undefined : continuationsOf(current.metadata).get(taskId);
      const going =
        latest?.state === 'started' || (latest?.state === 'starting' && latest.process === mine);
      if (going && lastRunOf(taskId, latest) === runId) return;
      throw new ContinuationNotYetError('The task changed while its next run was starting.');
    };
    const unplaced = unplacedOutcomesOf(session, taskId);
    const internal: InternalTaskStart = {
      a2aTask: () => taskId,
      ...(unplaced.length === 0 && endsInAnAnswerableRow(session, last.taskId, neverBegan)
        ? {}
        : {
            appendMessagesForRun: (runId: string) => [
              {
                id: `${runId}:continuation`,
                role: 'user' as const,
                content: reminderOf(first, unplaced),
                position: 0,
                createdAt: runtimeServices.clock.nowISO(),
                metadata: {},
                hidden: false,
              },
            ],
          }),
      // Judged inside the save that starts the run, and saved with it: the run is the task's from
      // the moment the session names it, and nothing that landed first is passed over.
      startGuard: (current, runId) => {
        const latest =
          current === undefined ? undefined : continuationsOf(current.metadata).get(taskId);
        if (
          current === undefined ||
          latest?.state !== 'owed' ||
          latest.process !== mine ||
          current.incarnation !== session.incarnation ||
          lastRunOf(taskId, latest) !== last.taskId ||
          current.metadata['lastRunId'] !== lastRunIdAtStart
        ) {
          throw new ContinuationNotYetError('The context changed before the task’s next run.');
        }
        onNamed(runId);
        currentRuns.set(taskId, runId);
        const { neverBegan: _neverBegan, ...kept } = withoutProcess(latest);
        return continuationMetadata(current.metadata, taskId, {
          ...kept,
          runs: [...latest.runs, runId],
          state: 'starting',
          ...(mine === undefined ? {} : { process: mine }),
        });
      },
      assertTaskAdmissionLive: assertStarting,
      authorizeTaskAdmission: assertStarting,
    };
    const runId = await startContinuationFrom(
      {
        tasks: {
          start: (name, input, options): Promise<TaskHandle> =>
            peers.startTask(name, input, options, internal),
        },
      },
      {
        sessionId: contextId,
        runId: last.taskId,
        agentName,
        owner: last.owner,
        // Whoever set the task off set this run off too, whoever answered.
        startedBy: last.startedBy,
        callIds: [],
      },
      session,
    );
    let canceled = false;
    let starting = false;
    await amend(contextId, async (current) => {
      canceled = false;
      starting = false;
      const latest = continuationsOf(current.metadata).get(taskId);
      if (latest === undefined) return undefined;
      canceled = latest.state === 'canceled';
      if (latest.state === 'owed' && !latest.runs.includes(runId)) {
        // Another process goes on with the task, or claimed the command and has not named its run.
        if (latest.process !== mine) {
          throw new ContinuationNotYetError('Another host is starting the task’s next run.');
        }
        if ((await core.tasks.record(runId)) === undefined) {
          // A host may have taken this run off the task without saying so, and left its command. A
          // run that never began and has no record is one that nobody will start.
          const workflow = await peers.getDurableRun(runId);
          if (
            workflow !== null &&
            workflow !== undefined &&
            outcomeOfWorkflow(workflow) === 'neverBegan'
          ) {
            await abandonCommand(last, runId);
          }
          throw new ContinuationNotYetError('Another host is starting the task’s next run.');
        }
        // The command had started this run already: a start whose own save this one replays.
        const runs = [...latest.runs, runId];
        return withContinuation(current, taskId, startedContinuation(taskId, { ...latest, runs }));
      }
      if (latest.state !== 'starting' || lastRunOf(taskId, latest) !== runId) return undefined;
      starting =
        launches.isOpen(runId) ||
        launches.endedUnlaunched(runId) ||
        launches.failureOf(runId) !== undefined;
      if (starting) return undefined;
      return withContinuation(current, taskId, startedContinuation(taskId, latest));
    });
    // What is known of its launch is asked for only while the task is starting.
    if (!starting) launches.forget(runId);
    if (canceled) peers.abortTask(runId, 'The task was canceled');
    announce(taskId);
    return starting;
  }

  /** Looks at every owed task of a context, one after another, and again while asked to. */
  function look(contextId: string): void {
    const previous = working.get(contextId);
    const lookNow = async (): Promise<void> => {
      await previous;
      for (const [taskId, noted] of Array.from(owed.get(contextId) ?? [])) {
        try {
          if (await advance(contextId, taskId)) continue;
          if (owed.get(contextId)?.get(taskId) === noted) forget(contextId, taskId);
          // A task reads differently once it is known whether a run of it started.
          announce(taskId);
        } catch (error) {
          // Nothing was decided: the intent stands, and the next look reads it again.
          report(taskId, error);
        }
      }
      // What put a start off may pass without a word: the next pass looks again.
      if (owed.has(contextId)) peers.ensureLazyExpirySweep();
    };
    const current = lookNow();
    working.set(contextId, current);
    detachBestEffortPromise(
      current.finally(() => {
        if (working.get(contextId) === current) working.delete(contextId);
      }),
    );
  }

  function note(contextId: string, taskId: string): void {
    const tasks = owed.get(contextId) ?? new Map<string, number>();
    tasks.set(taskId, (tasks.get(taskId) ?? 0) + 1);
    owed.set(contextId, tasks);
  }

  async function cancel(
    contextId: string,
    taskId: string,
  ): Promise<{ readonly lastRunId: string; readonly canceled: boolean }> {
    let lastRunId = taskId;
    let canceled = false;
    await amend(contextId, async (current) => {
      const latest = continuationsOf(current.metadata).get(taskId);
      lastRunId = lastRunOf(taskId, latest);
      const held = holdsApprovalOf(current.metadata, lastRunId);
      canceled = latest !== undefined || held;
      if (!canceled || latest?.state === 'canceled') return undefined;
      if (!held && latest?.state !== 'owed') {
        // A run that ended with nothing to follow has ended the task: that end stands. One that was
        // canceled or failed while it was being started may never have begun, and ends nothing.
        const last = await core.tasks.record(lastRunId);
        const settled = last?.settled;
        const stoppedAtStart = latest?.state === 'starting' && settled?.status !== 'completed';
        if (settled !== undefined && !stoppedAtStart) {
          canceled = false;
          return undefined;
        }
      }
      const { runs = [], neverBegan } = latest ?? {};
      return withContinuation(current, taskId, {
        runs,
        state: 'canceled',
        // A record that this run still has ends as the task does.
        ...(neverBegan === undefined ? {} : { neverBegan }),
      });
    });
    forget(contextId, taskId);
    announce(taskId);
    return { lastRunId, canceled };
  }

  function continueTask(contextId: string, taskId: string): void {
    note(contextId, taskId);
    announce(taskId);
    look(contextId);
  }

  return {
    continueTask,
    launches,
    async failureOfCanceledRun(runId, startedAt) {
      const record = await core.tasks.record(runId);
      const taskId = record?.a2aTask;
      if (record === undefined || taskId === undefined) return undefined;
      if (taskId === runId) {
        return record.launchFailed === true ? FIRST_RUN_DID_NOT_START_MESSAGE : undefined;
      }
      if (startedAt === undefined) return undefined;
      const session = await runtime.sessionStore?.load(record.contextId);
      if (session === undefined) return undefined;
      const continuation = continuationsOf(session.metadata).get(taskId);
      if (continuation?.state !== 'starting' || lastRunOf(taskId, continuation) !== runId) {
        return undefined;
      }
      return lostAnswerMessage(lostAnswerOf(session, taskId));
    },
    async noteUnrecordedEnd(runId) {
      const record = await core.tasks.record(runId);
      if (record?.a2aTask === undefined || record.settled !== undefined) return;
      note(record.contextId, record.a2aTask);
      look(record.contextId);
    },
    lookAgain() {
      launches.lookAgain();
      for (const contextId of owed.keys()) look(contextId);
    },
    owesRuns: () => owed.size > 0 || launches.areUndecided(),
    takeUp(session) {
      for (const [taskId, runId] of waitingTasksOf(session.metadata)) {
        // A run that is going here has begun.
        if (core.store.getRun(runId)?.status !== 'running') note(session.id, taskId);
      }
    },
    restore(session) {
      for (const [taskId, continuation] of continuationsOf(session.metadata)) {
        // A run the last process prepared may never have begun, whatever the intent says of it.
        const unsettled = continuation.state === 'started' && continuation.runs.length > 0;
        if (continuation.state === 'owed' || continuation.state === 'starting' || unsettled) {
          note(session.id, taskId);
        }
      }
    },
    async standingOf(contextId, taskId) {
      const session = await runtime.sessionStore?.load(contextId);
      const continuation =
        session === undefined ? undefined : continuationsOf(session.metadata).get(taskId);
      const lastRunId = lastRunOf(taskId, continuation);
      if (lastRunId !== taskId) currentRuns.set(taskId, lastRunId);
      // A run still to be looked at after a restart may never have begun, whatever was recorded.
      const doubted =
        continuation?.state === 'started' && owed.get(contextId)?.has(taskId) === true;
      return {
        continuation: doubted ? { ...continuation, state: 'starting' } : continuation,
        lastRunId,
        held: session !== undefined && holdsApprovalOf(session.metadata, lastRunId),
      };
    },
    async stateOfRun({ taskId: runId, contextId, a2aTask, external }) {
      if (a2aTask === undefined || a2aTask === runId) return undefined;
      const continuation = await storedContinuation(contextId, a2aTask);
      if (continuation === undefined) return undefined;
      // The host that took this run off the task stopped ahead of removing its record.
      const takenOff = continuation.neverBegan === runId;
      if (!takenOff && lastRunOf(a2aTask, continuation) !== runId) return undefined;
      if (continuation.state === 'canceled') return 'canceled';
      if (takenOff) return continuation.state === 'owed' ? 'starting' : undefined;
      return continuation.state === 'starting' && external !== true ? 'starting' : undefined;
    },
    async fail(contextId, taskId, runId) {
      await amend(contextId, (current) => {
        const failed = failTask(current, taskId, runId);
        return failed === current ? undefined : failed;
      });
      announce(taskId);
    },
    cancel,
    async endTaskOf(runId) {
      const record = await core.tasks.record(runId);
      if (record?.a2aTask !== undefined) await cancel(record.contextId, record.a2aTask);
    },
    async isCanceled(runId) {
      const record = await core.tasks.record(runId);
      if (record?.a2aTask === undefined) return false;
      const session = await runtime.sessionStore?.load(record.contextId);
      if (session === undefined) return false;
      return continuationsOf(session.metadata).get(record.a2aTask)?.state === 'canceled';
    },
    async release({ taskId, contextId, a2aTask }) {
      if (a2aTask !== taskId) return;
      forget(contextId, taskId);
      currentRuns.delete(taskId);
      try {
        await amend(contextId, (current) => withoutContinuation(current, taskId));
      } catch (error) {
        diagnose({
          level: 'error',
          scope: 'a2a-continuation',
          message: `[bureau] Could not let go of what was kept for removed A2A task "${taskId}": ${serializeUnknownError(error)}`,
          cause: error,
        });
      }
    },
    closeApprovals: (runId) => peers.closeRunApprovals(runId),
    async runAfter(contextId, taskId, runId) {
      note(contextId, taskId);
      look(contextId);
      for (let looking; (looking = working.get(contextId)) !== undefined;) await looking;
      const session = await runtime.sessionStore?.load(contextId);
      const continuation =
        session === undefined ? undefined : continuationsOf(session.metadata).get(taskId);
      const runs = [taskId, ...(continuation?.runs ?? [])];
      return runs[runs.indexOf(runId) + 1];
    },
    currentRunOf: (taskId) => currentRuns.get(taskId),
    onChanged(taskId, listener) {
      const held = listeners.get(taskId) ?? new Set();
      held.add(listener);
      listeners.set(taskId, held);
      return () => {
        held.delete(listener);
        if (held.size === 0) listeners.delete(taskId);
      };
    },
    async idle() {
      while (working.size > 0) await Promise.allSettled(working.values());
    },
  };
}
