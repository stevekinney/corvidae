/**
 * Resuming a context's last stopped turn (COR-2437): start a continuation run on the stored
 * conversation, with no message from the person. Built by `constructBureau` and reached only
 * through `createBureau`; the contexts facade calls into it. See `session-resume.ts` for the
 * contract, the continuation row and what is refused.
 */
import type { Mailbox } from '@lostgradient/weft';
import type { AgentDefinitions } from '../agent-catalog';
import { externalRunnerOf, isExternalSession } from '../external-runner-agent';
import type { BureauCore } from './core';
import type { CreateRunRequest } from '../bureau-types/runs';
import type { CreatedRunSummary } from '../command-ledger';
import { THREAD_LEASE_RETRY_MILLISECONDS } from '../bureau-construction-support';
import {
  BureauError,
  BureauShuttingDownError,
  ContextArchivedError,
  isStoreUnavailable,
} from '../bureau-errors';
import {
  contextTombstoneKey,
  deletedContextRefusal,
  readContextTombstone,
} from '../context-tombstone';
import { type AgUiLease, createAgUiLeases, releaseQuietly } from '../http/ag-ui-lease';
import type { SessionPendingReview } from '../bureau-types/reviews';
import type { SessionTaskFields } from '../run-request-validation';
import { type RunStarter, startedByField } from '../run-starter';
import {
  type ResumeTurnRequest,
  type ResumeTurnResult,
  SessionResumeRefusedError,
  commandContinuesAnotherRun,
  CONTINUATION_PREVIOUS_PROJECTION_METADATA_KEY,
  continuationAdmissionFenceKey,
  continuationMarker,
  continuationRow,
  judgeResumableTurn,
  startedContinuation,
} from '../session-resume';
import { forEachOpenReceipt } from '../session-input-settlement';
import { processLeaseKey, readProcessLease } from '../process-lease';
import { TASK_OWNER_LOST_FINISH_REASON, TASK_RECORD_KEY_PREFIX } from '../task-registry';
import {
  type AgentSession,
  type SessionStore,
  sessionArchivedAtOf,
  sessionOriginOf,
} from '@lostgradient/operative';
import { getOwn, removeMessage } from 'conversationalist';

/** The finish reasons of a failed run that going on may get past: the model call itself failed. */
const RETRYABLE_FAILURES: ReadonlySet<string> = new Set(['error']);

/** The callables session resuming reads from elsewhere in `constructBureau`. */
export interface SessionResumePeers {
  /** How a run began: `api-key` once it took words from a key. */
  readonly runStarter: (runId: string) => Promise<RunStarter | undefined>;
  /** The reviews pending on any run of this Bureau. */
  readonly listPendingReviews: () => SessionPendingReview[];
  /** The ids of the runs of one incarnation of a session that are live in any process. */
  readonly liveSessionRunIdsEverywhere: (
    sessionId: string,
    incarnation: string,
    namedRunId?: string,
  ) => Promise<string[]>;
  /** Resolves once the session holds the run's end, when this process is the one to save it. */
  readonly whenRunRecorded: (runId: string) => Promise<void>;
  /** The follow-up queue of one incarnation of a session, when this Bureau keeps one. */
  readonly tryGetSessionInputMailbox: (
    sessionId: string,
    incarnation: string,
  ) => Mailbox | undefined;
  /** Creates a session run from a request, as `Bureau.createRun` does. */
  readonly createRunFromRequest: (
    request: CreateRunRequest & SessionTaskFields,
  ) => Promise<CreatedRunSummary>;
}

/** Builds the session resuming of one Bureau. Synchronous, and registers nothing. */
export function createSessionResume<D extends AgentDefinitions>(
  core: BureauCore<D>,
  peers: SessionResumePeers,
) {
  const { runtimeServices, runtime } = core;

  /** Resumes this process is running, by command, so a duplicate shares one. */
  const inFlightResumes = new Map<string, { runId: string; result: Promise<ResumeTurnResult> }>();

  function refuse(reason: SessionResumeRefusedError['reason'], message: string): never {
    throw new SessionResumeRefusedError(reason, message);
  }

  /**
   * Lets the context's last stopped turn go on (COR-2437). See {@link BureauContexts.resumeTurn}.
   * A concurrent duplicate in this process shares the one attempt; one in another process waits for
   * the thread's lease and is answered the run the first one started.
   */
  async function resumeSessionTurn(
    sessionId: string,
    request: ResumeTurnRequest,
  ): Promise<ResumeTurnResult> {
    // Read before anything awaits: a caller changing its request object later changes nothing.
    const owner = request.owner;
    const commandId = request.commandId;
    const runId = request.runId;
    if (core.runAdmissionClosed) {
      throw new BureauShuttingDownError(
        'Cannot resume a turn: Bureau is shutting down.',
        runtimeServices.clock.nowISO(),
      );
    }
    const key = JSON.stringify([owner, sessionId, commandId]);
    const running = inFlightResumes.get(key);
    if (running !== undefined) {
      if (running.runId !== runId) {
        refuse('command-conflict', `The command "${commandId}" resumes another run's turn.`);
      }
      return running.result;
    }
    const attempt = runResumeAttempt(sessionId, runId, owner, commandId, request.startedBy);
    inFlightResumes.set(key, { runId, result: attempt });
    try {
      return await attempt;
    } finally {
      inFlightResumes.delete(key);
    }
  }

  async function runResumeAttempt(
    sessionId: string,
    runId: string,
    owner: string,
    commandId: string,
    startedBy: ResumeTurnRequest['startedBy'],
  ): Promise<ResumeTurnResult> {
    const sessions = runtime.sessionStore;
    if (sessions === undefined) {
      throw new BureauError('This Bureau keeps no sessions to resume a turn of.', 'BAD_REQUEST');
    }
    await endSaved(runId);
    // COR-3702 — a message sent through the AG-UI mount decides under the thread's lease, and so
    // does this, so neither starts a run from what the other is changing. A held lease is waited for
    // as a deletion waits for it, while its holder renews it or until it expires: whoever holds it is
    // starting a run on this thread, or deleting it, and that settles what this one answers.
    const leases =
      runtime.kv === undefined
        ? undefined
        : createAgUiLeases({ kv: runtime.kv, runtime: runtimeServices });
    for (;;) {
      if (core.runAdmissionClosed) {
        throw new BureauShuttingDownError(
          'Cannot resume a turn: Bureau is shutting down.',
          runtimeServices.clock.nowISO(),
        );
      }
      const session = await loadResumable(sessions, sessionId, runId);
      const answered = await answeredAlready(sessions, session, runId, owner, commandId);
      if (answered !== undefined) return answered;
      const lease = await leases?.acquire('thread', sessionId);
      if (leases === undefined || lease !== undefined) {
        try {
          const result = await startContinuation(
            sessions,
            sessionId,
            runId,
            owner,
            commandId,
            startedBy,
            lease,
          );
          if (result !== 'lease-lost') return result;
        } finally {
          if (lease !== undefined) await releaseQuietly(lease);
        }
        continue;
      }
      await new Promise<void>((resolve) => {
        runtimeServices.timers.setTimeout(resolve, THREAD_LEASE_RETRY_MILLISECONDS);
      });
    }
  }

  /**
   * Resolves once this process has saved the end of `runId`, in the chat and in its task, when the
   * run has ended here (COR-3702). A person is told of a failure before either save lands, or has
   * begun, and a retry pressed then is not told that the turn is still going. A run that has not
   * ended is not waited for.
   */
  async function endSaved(runId: string): Promise<void> {
    // A write already under way comes first: until it lands the task may read as neither.
    await core.tasks.settlementWritten(runId);
    const task = await core.tasks.get(runId);
    if (task?.status !== 'failed' && task?.status !== 'canceled') return;
    await peers.whenRunRecorded(runId).catch(() => undefined);
    await core.tasks.settlementWritten(runId);
  }

  /**
   * {@link loadVisible}, refusing a chat whose agent Bureau does not run itself: the one that ran
   * its last turn, or the one the chat's name stands for now.
   */
  async function loadResumable(
    sessions: SessionStore,
    sessionId: string,
    runId: string,
  ): Promise<AgentSession> {
    const session = await loadVisible(sessions, sessionId);
    // COR-3134 — a stopped turn of an external agent cannot go on: its runner resumes from the
    // state it saved, on the next turn, and never from a transcript Bureau replays. An agent that
    // became external since is given no turn either: the continuation has no message for its runner.
    if (
      (await isExternalSession(core, session)) ||
      externalRunnerOf(core.agentCatalog.find(session.agentName)) !== undefined
    ) {
      // COR-3702 — after the refusal below a caller may send the message again. One that names an
      // earlier run has not seen the turn that did, so it is told that first.
      if (session.metadata['lastRunId'] !== runId) {
        return refuse('not-latest-turn', 'A later run is the last of this context.');
      }
      throw new BureauError(
        `Session "${sessionId}" runs an agent outside Bureau, and its turn cannot be resumed.`,
        'UNSUPPORTED_CAPABILITY',
      );
    }
    return session;
  }

  /**
   * What a turn that already went on answers without the thread's lease: the run it went on as, or
   * that it went on under another command. `undefined` when it has not, and while the continuation
   * is still being prepared, which its holder may yet take back.
   */
  async function answeredAlready(
    sessions: SessionStore,
    read: AgentSession,
    runId: string,
    owner: string,
    commandId: string,
  ): Promise<ResumeTurnResult | undefined> {
    let session = read;
    if (await retireOrphanedContinuation(sessions, session, runId, owner, commandId)) {
      session = await loadVisible(sessions, session.id);
    }
    const marker = continuationMarker(session, runId);
    if (marker === undefined) return undefined;
    try {
      await assertContinuationStarted(marker.continuationRunId);
    } catch (error) {
      if (error instanceof SessionResumeRefusedError) return undefined;
      throw error;
    }
    return replayOf(session, runId, owner, commandId);
  }

  /**
   * Judges the turn and starts its continuation, while this caller holds the thread's lease. A
   * lease that was lost before the start answers `lease-lost`, and nothing was started.
   */
  async function startContinuation(
    sessions: SessionStore,
    sessionId: string,
    runId: string,
    owner: string,
    commandId: string,
    startedBy: ResumeTurnRequest['startedBy'],
    lease: AgUiLease | undefined,
  ): Promise<ResumeTurnResult | 'lease-lost'> {
    let session = await loadResumable(sessions, sessionId, runId);
    if (await retireOrphanedContinuation(sessions, session, runId, owner, commandId)) {
      session = await loadVisible(sessions, sessionId);
    }
    // A command that already started its continuation is answered with it, before any judgment:
    // the turn it went on from is no longer the chat's last.
    const replay = await replayOf(session, runId, owner, commandId);
    if (replay !== undefined) return replay;
    if (sessionArchivedAtOf(session.metadata) !== null) throw new ContextArchivedError(sessionId);
    if (await retireUnlaunched(sessions, session, runId)) {
      return refuse('nothing-to-resume', 'The start of the run failed and was taken back.');
    }
    await assertLastResumableRun(session, runId);
    const judged = judgeResumableTurn(session, runId);
    if (!judged.ok) {
      // COR-3702 — as above, for a run whose record does not say which one it went on from: its
      // start was taken back when it is the newest, has ended, and the chat names an earlier one.
      const recorded = session.metadata['lastRunStatus'];
      if (
        session.metadata['lastRunId'] !== runId &&
        (recorded === 'error' || recorded === 'aborted')
      ) {
        return refuse('nothing-to-resume', 'The start of the run failed and was taken back.');
      }
      return refuse(judged.reason, judged.message);
    }
    await assertNothingQueued(session);
    if (lease !== undefined && !(await lease.renew())) return 'lease-lost';
    // Kept from before the save: one that landed and lost its answer is taken back like any other.
    let allocatedRunId: string | undefined;
    let started: CreatedRunSummary;
    try {
      started = await peers.createRunFromRequest({
        agentName: session.agentName,
        sessionId,
        principal: owner,
        // It goes on with the turn's words, a key's among them.
        ...startedByField(startedBy ?? (await peers.runStarter(runId))),
        continuesRunId: runId,
        origin: { kind: 'chat' },
        appendMessagesForRun: (continuationRunId) => {
          allocatedRunId = continuationRunId;
          return [
            continuationRow(
              runId,
              commandId,
              owner,
              continuationRunId,
              runtimeServices.clock.nowISO(),
              core.processLease.processId,
              JSON.stringify(stoppedProjection(session.metadata)),
            ),
          ];
        },
        taskAdmissionFence: continuationAdmissionFenceKey,
        authorizeTaskAdmission: async (continuationRunId, kind) => {
          if (runtime.kv === undefined) return;
          const key = continuationAdmissionFenceKey(continuationRunId);
          const authorizedReceipt = continuationReceiptValue(
            kind === 'durable' ? 'durable-authorized' : 'local-authorized',
            continuationRunId,
          );
          // COR-3729 — a deletion records itself before it removes anything, so in one write with
          // that record's absence, a run launches only in a chat that is not deleted.
          const authorized = await runtime.kv.conditionalBatch(
            [
              { key, expectedValue: null },
              { key: contextTombstoneKey(sessionId), expectedValue: null },
            ],
            [{ type: 'set', key, value: authorizedReceipt }],
          );
          if (!authorized)
            throw new Error(`Continuation admission for "${continuationRunId}" was retired.`);
        },
        confirmTaskAdmission: async (continuationRunId) => {
          if (runtime.kv === undefined) return;
          const key = continuationAdmissionFenceKey(continuationRunId);
          const authorizedReceipt = continuationReceiptValue('local-authorized', continuationRunId);
          const launchedReceipt = continuationReceiptValue('launched', continuationRunId);
          if (
            !(await runtime.kv.conditionalBatch(
              [{ key, expectedValue: authorizedReceipt }],
              [{ type: 'set', key, value: launchedReceipt }],
            )) &&
            continuationReceipt(await runtime.kv.get(key), continuationRunId) !== 'launched'
          ) {
            throw new Error(`Continuation admission for "${continuationRunId}" was retired.`);
          }
        },
        rejectTaskAdmission: async (continuationRunId) => {
          if (runtime.kv === undefined) return true;
          const key = continuationAdmissionFenceKey(continuationRunId);
          const authorizedReceipt = continuationReceiptValue('local-authorized', continuationRunId);
          const rejectedReceipt = continuationReceiptValue('rejected', continuationRunId);
          if (
            await runtime.kv.conditionalBatch(
              [{ key, expectedValue: authorizedReceipt }],
              [{ type: 'set', key, value: rejectedReceipt }],
            )
          )
            return true;
          return continuationReceipt(await runtime.kv.get(key), continuationRunId) !== 'launched';
        },
        assertTaskAdmissionLive: async (continuationRunId) => {
          if (
            runtime.kv !== undefined &&
            (await runtime.kv.get(continuationAdmissionFenceKey(continuationRunId))) !== null
          ) {
            throw new Error(`Continuation admission for "${continuationRunId}" was retired.`);
          }
        },
        // Judged again inside the save that starts the run: whatever landed since wins.
        startGuard: (current: AgentSession | undefined) => {
          if (current === undefined || current.incarnation !== session.incarnation) {
            throw new BureauError(`Session "${sessionId}" not found`, 'NOT_FOUND');
          }
          const again = judgeResumableTurn(current, runId);
          if (!again.ok) refuse(again.reason, again.message);
        },
      });
    } catch (error) {
      if (allocatedRunId !== undefined) {
        try {
          if (
            runtime.kv !== undefined &&
            continuationReceipt(
              await runtime.kv.get(continuationAdmissionFenceKey(allocatedRunId)),
              allocatedRunId,
            ) === 'launched'
          ) {
            const latest = await sessions.load(sessionId);
            const raced =
              latest === undefined ? undefined : await replayOf(latest, runId, owner, commandId);
            if (raced !== undefined) return raced;
          }
          // A start that failed late has registered its run, which saves its own end into the chat:
          // after the take-back, that save would put the row back.
          await peers.whenRunRecorded(allocatedRunId).catch(() => undefined);
          // The save refuses another incarnation, so what it wrote is in this one.
          await rollbackFailedContinuation(sessions, session, runId, owner, commandId, {
            runId: allocatedRunId,
            incarnation: session.incarnation,
          });
          await refuseDeleted(sessionId, owner, allocatedRunId);
        } catch (undoing) {
          // A store that is still away is told as the start was.
          throw isStoreUnavailable(undoing) ? error : undoing;
        }
      }
      // A duplicate in another process may have started the continuation first: its row answers.
      if (error instanceof SessionResumeRefusedError) {
        const latest = await sessions.load(sessionId);
        const raced =
          latest === undefined ? undefined : await replayOf(latest, runId, owner, commandId);
        if (raced !== undefined) return raced;
      }
      throw error;
    }
    return { contextId: sessionId, runId: started.id, resumedRunId: runId };
  }

  /**
   * COR-3729 — refuses the start of `runId`, which failed, as one in a deleted chat when the chat was
   * deleted meanwhile. The deletion has read the chat's tasks by then, so the one this start may have
   * written since is removed here.
   */
  async function refuseDeleted(sessionId: string, owner: string, runId: string): Promise<void> {
    if (runtime.kv === undefined) return;
    const tombstone = await readContextTombstone(runtime.kv, sessionId);
    if (tombstone === undefined) return;
    await core.tasks.remove(runId);
    throw deletedContextRefusal(sessionId, owner, tombstone);
  }

  /** The session, or the not-found every caller sees for one this Bureau does not show. */
  async function loadVisible(sessions: SessionStore, sessionId: string): Promise<AgentSession> {
    const session = await sessions.load(sessionId);
    // A tried chat's agent is held for it alone, as for a fork: it reads as one that does not exist.
    if (session === undefined || sessionOriginOf(session.metadata) === 'try') {
      throw new BureauError(`Session "${sessionId}" not found`, 'NOT_FOUND');
    }
    return session;
  }

  /** The answer to a command that already started its continuation, or `undefined`. */
  async function replayOf(
    session: AgentSession,
    runId: string,
    owner: string,
    commandId: string,
  ): Promise<ResumeTurnResult | undefined> {
    if (commandContinuesAnotherRun(session, runId, commandId, owner)) {
      return refuse('command-conflict', `The command "${commandId}" resumed another run's turn.`);
    }
    const started = startedContinuation(session, runId, commandId, owner);
    if (started === undefined) return undefined;
    if (started.kind === 'other-command') {
      return refuse('not-latest-turn', 'The turn already went on under another command.');
    }
    await assertContinuationStarted(started.runId);
    return { contextId: session.id, runId: started.runId, resumedRunId: runId };
  }

  /**
   * Retires a marker whose owner demonstrably died before recording its task. The lease value and
   * absent task record share one conditional write with the negative admission fence, so a paused
   * original process cannot admit after this caller has removed its marker.
   */
  async function retireOrphanedContinuation(
    sessions: SessionStore,
    session: AgentSession,
    resumedRunId: string,
    owner: string,
    _commandId: string,
  ): Promise<boolean> {
    const marker = continuationMarker(session, resumedRunId);
    if (marker === undefined || marker.owner !== owner || runtime.kv === undefined) return false;
    const { continuationRunId, processId } = marker;
    if (processId === undefined || processId === '') return false;
    const lease = await readProcessLease(runtime.kv, processId, runtimeServices.clock.now());
    if (lease.state !== 'absent' && lease.state !== 'expired') return false;
    const fenceKey = continuationAdmissionFenceKey(continuationRunId);
    const taskKey = `${TASK_RECORD_KEY_PREFIX}${continuationRunId}`;
    const observedTask = await runtime.kv.get(taskKey);
    const observedReceipt = await runtime.kv.get(fenceKey);
    const state = continuationReceipt(observedReceipt, continuationRunId);
    if (observedReceipt !== null && state === undefined) return false;
    if (state === 'launched' || state === 'durable-authorized') return false;
    if (state === 'local-authorized') {
      const task = await core.tasks.record(continuationRunId);
      // A one-shot failure confirming a run after local registration leaves this receipt at its
      // pre-confirmation state. Once the owner is gone, any persisted terminal is the durable
      // proof that the registered run really happened, not a pre-launch shell to retire.
      if (task?.settled === undefined) return false;
      const acknowledged = await runtime.kv.conditionalBatch(
        [
          { key: processLeaseKey(processId), expectedValue: lease.raw },
          { key: taskKey, expectedValue: observedTask },
          { key: fenceKey, expectedValue: observedReceipt },
        ],
        [
          {
            type: 'set',
            key: fenceKey,
            value: continuationReceiptValue('launched', continuationRunId),
          },
        ],
      );
      return (
        acknowledged ||
        continuationReceipt(await runtime.kv.get(fenceKey), continuationRunId) === 'launched'
      );
    }
    const replacementReceipt = continuationReceiptValue('retired', continuationRunId);
    const reserved = await runtime.kv.conditionalBatch(
      [
        { key: processLeaseKey(processId), expectedValue: lease.raw },
        { key: taskKey, expectedValue: observedTask },
        { key: fenceKey, expectedValue: observedReceipt },
      ],
      [{ type: 'set', key: fenceKey, value: replacementReceipt }],
    );
    if (!reserved) return false;
    // The fence makes a late prepared holder abandon before any lifecycle work. Its task record
    // is now a pre-launch admission only, so remove it before the replacement continuation starts.
    if (observedTask !== null) await core.tasks.remove(continuationRunId);
    return removeContinuation(sessions, session, resumedRunId, continuationRunId);
  }

  /**
   * Whether `runId` was started to go on with an earlier turn and never launches (COR-3702). A start
   * that lost its store, or whose host died, leaves its run on record in one of many states, and
   * none of them says whether it still goes on. Its admission receipt does: a run launches only over
   * an empty one, so a caller that turns the empty receipt into `retired` has settled that it never
   * will, also for a host that is only slow. The chat is then put back to the run before, when it
   * still names this one. Only that and the receipt decide, so a caller that dies between the two is
   * repeated by the next. The caller holds the thread's lease.
   */
  async function retireUnlaunched(
    sessions: SessionStore,
    session: AgentSession,
    runId: string,
  ): Promise<boolean> {
    if (runtime.kv === undefined) return false;
    const record = await core.tasks.record(runId);
    const before = record?.continuesRunId;
    // A run that goes on from no other has no receipt, and an empty one says nothing of it.
    if (
      before === undefined ||
      record?.contextId !== session.id ||
      record.incarnation !== session.incarnation
    ) {
      return false;
    }
    // The chat went on, so the run is not its last turn's any more.
    const named = session.metadata['lastRunId'];
    if (named !== runId && named !== before) return false;
    const key = continuationAdmissionFenceKey(runId);
    const retired =
      (await runtime.kv.get(key)) === null &&
      (await runtime.kv.conditionalBatch(
        [{ key, expectedValue: null }],
        [{ type: 'set', key, value: continuationReceiptValue('retired', runId) }],
      ));
    const state = retired ? 'retired' : continuationReceipt(await runtime.kv.get(key), runId);
    if (state !== 'retired' && state !== 'rejected') return false;
    await removeContinuation(sessions, session, before, runId);
    return true;
  }

  /**
   * Takes the row of the continuation `continuationRunId` out of the chat, which then names the run
   * it went on from again. Changes nothing once the chat holds another continuation, or none.
   */
  async function removeContinuation(
    sessions: SessionStore,
    session: AgentSession,
    resumedRunId: string,
    continuationRunId: string,
  ): Promise<boolean> {
    let removed = false;
    await sessions.update(session.id, (current) => {
      if (current === undefined || current.incarnation !== session.incarnation) return undefined;
      const recorded = continuationMarker(current, resumedRunId);
      if (recorded?.continuationRunId !== continuationRunId) return undefined;
      const projection = projectionOf(
        getOwn(current.conversationHistory.messages, `${resumedRunId}:continuation`)?.metadata?.[
          CONTINUATION_PREVIOUS_PROJECTION_METADATA_KEY
        ],
      );
      const metadata = { ...current.metadata };
      if (metadata['lastRunId'] === continuationRunId && projection !== undefined) {
        restoreStoppedProjection(metadata, projection);
      }
      removed = true;
      return {
        ...current,
        metadata,
        conversationHistory: removeMessage(
          current.conversationHistory,
          `${resumedRunId}:continuation`,
        ),
      };
    });
    return removed;
  }

  /** Refuses unless the continuation's scoped durable admission receipt was written. */
  async function assertContinuationStarted(continuationRunId: string): Promise<void> {
    if (runtime.kv !== undefined) {
      const receipt = continuationReceipt(
        await runtime.kv.get(continuationAdmissionFenceKey(continuationRunId)),
        continuationRunId,
      );
      if (receipt === 'launched' || receipt === 'durable-authorized') return;
    }
    if (runtime.durable === undefined) {
      if (core.store.getRun(continuationRunId) !== undefined) return;
      return refuse('turn-running', 'The continuation is still being prepared.');
    }
    if (runtime.kv === undefined) {
      const record = await runtime.durable.engine.get(continuationRunId);
      if (record !== null && record !== undefined && record.status !== 'pending') return;
      return refuse('turn-running', 'The continuation is still being prepared.');
    }
    // A task and a prepared engine shell both precede authorization. Neither proves that this
    // continuation can launch: its owner may have died after prepare, and recovery may retire the
    // exact unclaimed admission. The scoped receipt is the only durable start fact.
    const task = await core.tasks.record(continuationRunId);
    if (task !== undefined) {
      return refuse('turn-running', 'The continuation is still being prepared.');
    }
    return refuse('turn-running', 'The continuation start is in doubt.');
  }

  function continuationReceipt(
    value: string | null | undefined,
    continuationRunId: string,
  ): 'durable-authorized' | 'local-authorized' | 'launched' | 'rejected' | 'retired' | undefined {
    if (value === null || value === undefined) return undefined;
    try {
      const parsed: unknown = JSON.parse(value);
      const state =
        parsed !== null &&
        typeof parsed === 'object' &&
        (parsed as Record<string, unknown>)['runId'] === continuationRunId
          ? (parsed as Record<string, unknown>)['state']
          : undefined;
      return state === 'durable-authorized' ||
        state === 'local-authorized' ||
        state === 'launched' ||
        state === 'rejected' ||
        state === 'retired'
        ? state
        : undefined;
    } catch {
      return undefined;
    }
  }

  function continuationReceiptValue(
    state: 'durable-authorized' | 'local-authorized' | 'launched' | 'rejected' | 'retired',
    runId: string,
  ): string {
    return JSON.stringify({ state, runId });
  }

  /**
   * Removes the marker of this exact rejected admission. The atomic update keeps rows and metadata
   * that arrived after the failure, and only restores the stopped-run projection while this failed
   * attempt still owns it.
   */
  async function rollbackFailedContinuation(
    sessions: SessionStore,
    before: AgentSession,
    resumedRunId: string,
    owner: string,
    commandId: string,
    continuation: { readonly runId: string; readonly incarnation: string },
  ): Promise<void> {
    const markerId = `${resumedRunId}:continuation`;
    await sessions.update(before.id, (current) => {
      if (current === undefined || current.incarnation !== continuation.incarnation)
        return undefined;
      const recorded = startedContinuation(current, resumedRunId, commandId, owner);
      if (recorded?.kind !== 'started' || recorded.runId !== continuation.runId) return undefined;
      const metadata = { ...current.metadata };
      if (metadata['lastRunId'] === continuation.runId) {
        restoreStoppedProjection(metadata, before.metadata);
      }
      return {
        ...current,
        metadata,
        conversationHistory: removeMessage(current.conversationHistory, markerId),
      };
    });
  }

  function restoreStoppedProjection(
    metadata: AgentSession['metadata'],
    before: AgentSession['metadata'],
  ): void {
    for (const key of [
      'lastRunId',
      'lastRunStatus',
      'lastFinishReason',
      'lastError',
      'lastRunEndReason',
    ]) {
      const value = Object.hasOwn(before, key) ? before[key] : undefined;
      if (value === undefined) delete metadata[key];
      else metadata[key] = value;
    }
  }

  function stoppedProjection(metadata: AgentSession['metadata']): AgentSession['metadata'] {
    const projection: AgentSession['metadata'] = {};
    for (const key of [
      'lastRunId',
      'lastRunStatus',
      'lastFinishReason',
      'lastError',
      'lastRunEndReason',
    ]) {
      const value = Object.hasOwn(metadata, key) ? metadata[key] : undefined;
      if (value !== undefined) projection[key] = value;
    }
    return projection;
  }

  function projectionOf(value: unknown): AgentSession['metadata'] | undefined {
    if (typeof value !== 'string') return undefined;
    try {
      const parsed: unknown = JSON.parse(value);
      return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as AgentSession['metadata'])
        : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Refuses, from the task registry, a run that is not this context's last, that is going or
   * waiting on a person, whose process stopped, that finished, or that failed on a cause going on
   * would meet again. A run of another context, or of an earlier incarnation of this one, reads as
   * one the context does not have.
   */
  async function assertLastResumableRun(session: AgentSession, runId: string): Promise<void> {
    const record = await core.tasks.record(runId);
    if (
      record === undefined ||
      record.contextId !== session.id ||
      record.incarnation !== session.incarnation
    ) {
      return refuse('run-not-found', `The context has no run "${runId}".`);
    }
    const newest = await core.tasks.enumerate({ contextId: session.id, limit: 1, offset: 0 });
    if (newest.tasks[0]?.id !== runId) {
      return refuse('not-latest-turn', 'Only the turn of the context’s last run can go on.');
    }
    const view = await core.tasks.get(runId);
    const waiting =
      (view?.openWaits.length ?? 0) > 0 ||
      peers.listPendingReviews().some((review) => review.runId === runId);
    if (waiting) {
      return refuse(
        'turn-awaiting-person',
        'The turn waits on an approval or a question, and goes on once it is answered.',
      );
    }
    const settled = record.settled;
    const live = await peers.liveSessionRunIdsEverywhere(session.id, session.incarnation, runId);
    if (settled === undefined || live.includes(runId)) {
      return refuse('turn-running', 'The turn is still going.');
    }
    if (settled.finishReason === TASK_OWNER_LOST_FINISH_REASON) {
      return refuse(
        'turn-recovering',
        'The process running the turn stopped; the Bureau that next boots goes on with the run from its checkpoint, or ends it when it cannot.',
      );
    }
    if (settled.status === 'completed') {
      return refuse(
        'turn-finished',
        'The turn finished, and a finished turn has nothing to go on with.',
      );
    }
    if (settled.status === 'failed' && !RETRYABLE_FAILURES.has(settled.finishReason ?? '')) {
      return refuse(
        'run-not-resumable',
        'The run failed on a cause that going on would only meet again.',
      );
    }
  }

  /** Refuses while a follow-up the person sent is still queued for the context. */
  async function assertNothingQueued(session: AgentSession): Promise<void> {
    const mailbox = peers.tryGetSessionInputMailbox(session.id, session.incarnation);
    if (mailbox === undefined) return;
    let open = 0;
    await forEachOpenReceipt(mailbox, () => {
      open += 1;
      return Promise.resolve();
    });
    if (open > 0) {
      return refuse(
        'follow-ups-queued',
        'A follow-up the person sent is still queued for the context.',
      );
    }
  }

  return { resumeSessionTurn };
}
