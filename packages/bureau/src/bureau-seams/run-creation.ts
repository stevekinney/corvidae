/**
 * Run creation (COR-2376 slice S2): `createRunFromRequest`, the one path that admits a session run,
 * with the run-creation ledger it claims and releases. Built by `constructBureau` and reached only
 * through `createBureau`. It and task start call each other through `peers`.
 */
import {
  type ActiveRun,
  type AgentSession,
  type CombinedOperativeEventMap,
  type DurableRunDeps,
  HumanWaitParkedEvent,
  type JSONValue,
  type CleanupAcknowledgement as RunCleanupAcknowledgement,
  type RunOptions,
  SESSION_OWNER_METADATA_KEY,
  type SessionInputGate,
  SteeringAppliedEvent,
  appendAgentInput,
  bureauInvariantsField,
  type ExternalRunner,
  createActiveRun,
  createExternalActiveRun,
  type ExternalActiveRunOptions,
  createRunFinishedFrame,
  createRunStartedFrame,
  isFailureFinishReason,
  readGenerationProfile,
  runScopedExecutionContextOf,
  sessionArchivedAtOf,
} from '@lostgradient/operative';
import { createToolbox } from 'armorer';
import type { AgentDefinitions } from '../agent-catalog';
import {
  externalRunnerOf,
  externalTurnSlotsOf,
  runnerStateMetadata,
  savedRunnerState,
} from '../external-runner-agent';
import { readFileAgentBinding } from '../agent-file-catalog';
import { externalRunAgent } from '../external-run-agent';
import type { ExternalRecovery } from '../process-lease';
import { describeDefinitionDrift } from '../agent-definition-pin';
import { chatIncarnationFrom, combineContributions } from '../run-contributors';
import { definitionUseOf } from '../run-definition-contributors';
import { owedRunsOf } from '../a2a-continuation';
import { continuedRunOf } from '../disabled-agent-admission';
import { BUREAU_AGENT_NAME, detachBestEffortPromise } from '../bureau-construction-support';
import type { BureauCore, ChatRunSpend } from './core';
import type { RunLaunches } from '../run-launches';
import {
  BureauError,
  ContextArchivedError,
  ContextDeletedError,
  isStoreUnavailable,
  RunStartStoreUnavailableError,
  toBadRequest,
} from '../bureau-errors';
import { deletedContextRefusal, readContextTombstone } from '../context-tombstone';
import { reservedStartCapability } from '../reserved-review-recovery.ts';
import { engineForStartedRuns } from '../started-run-engine';
import type { BureauSteeringGate } from '../steering';
import {
  SESSION_AGENT_DEFINITION_HASH_METADATA_KEY,
  SESSION_AGENT_REVISION_METADATA_KEY,
  sessionPinMetadata,
} from '../session-agent-revision';
import { registerTrailingOnStep } from '../bureau-invariant-hooks';
import { sessionRunMediaOptions } from '../provider-resolution';
import {
  type BureauToolbox,
  type CatalogRunRecordedDefinition,
  type SessionAgentRun,
  type SessionAgentRunResolution,
} from '../runtime-composition-types';
import { wireDurableOptInTools } from '../run-request-context';
import { CompletableEventTarget } from '@lostgradient/lifecycle';
import type { ConditionalTextValueStore } from '@lostgradient/storage';
import type { Conversation, ConversationHistory } from 'conversationalist';
import { createConversationHistory } from 'conversationalist';
import type {
  CreateRunRequest,
  LocateRunCreationReceiptRequest,
  RunSummary,
} from '../bureau-types/runs';
import type { PendingReview } from '../bureau-types/reviews';
import type { ServerFrame } from '../bureau-types/frames';
import {
  type CreatedRunSummary,
  type RunCreationAttempt,
  type RunCreationReceiptLocation,
  RunCreationReceiptUnrecordedError,
  digestRunCreationPayload,
  serializeTaskInput,
  serializeTaskRequestContext,
  serializeReservedTaskRequestContext,
} from '../command-ledger';
import type { ReleasableConversation } from '../catalog-run-asset-release';
import {
  SESSION_END_REASON_HOST_STOPPED,
  type createSessionPersistence,
} from '../bureau-session-persistence';
import {
  SessionAgentConflictError,
  SessionOwnerConflictError,
  isSessionAuthorityAuthorized,
  resolveSessionOwner,
} from '../session-authority';
import {
  type SessionTaskFields,
  appendRequestRows,
  assertConversationAnswerable,
  legacyTaskInputOf,
  rejectUnopenableNewSessionIdentifier,
  requestTextOf,
  validateCreateRunRequest,
} from '../run-request-validation';
import {
  type SteeringLogEvent,
  ReservedRunSteeringFenceLostError,
  steeringSessionRunTag,
} from '../steering-log';
import {
  isTrustedReviewedOrigin,
  type TaskOrigin,
  taskOriginOfStart,
  taskOriginTag,
} from '../task-origin';
import type { TaskRecord, TaskToolGrant } from '../task-registry';
import { attachRunEventFeed } from '../run-event-feed-attachment.ts';
import { bindRunWorkspaceAuthority } from '../run-authority.ts';
import {
  buildTerminalReportFromAbortedEvent,
  buildTerminalReportFromCompletedEvent,
  createRunFrameForwarder,
} from '../run-envelope';
import { copyAgentOwnedRunOptions, sessionExecuteOptions } from '../session-agent-options';
import { createPendingApprovalPersistHook } from '../approval-state-records';
import { humanInputSchemasOf } from '../human-input-option';
import { isTryAgentName } from '../agent-try';
import { announceSteeringTransitions } from '../steering-transition-events';
import { normalizeRunRequestContext, persistedRequestAuthority } from '../session-request-context';
import { ownerFromPrincipal, ownerOrLocal } from '../owner-of-record';
import { recordedStarter, startedByField } from '../run-starter';
import { workingFolderRefusal } from '../agent-working-folder';
import { chatRunAttribution, serializeRunState, serializeUnknownError } from '../serialization';

/** The callables run creation reads from elsewhere in `constructBureau`. */
export interface RunCreationPeers {
  /** Loads a session and its conversation. */
  readonly loadConversation: ReturnType<typeof createSessionPersistence>['loadConversation'];
  /** Saves a session's conversation and metadata. */
  readonly saveSession: ReturnType<typeof createSessionPersistence>['saveSession'];
  /** Follows a catalog asset release, so shutdown waits for it. */
  readonly trackCatalogAssetRelease: (pending: Promise<void>) => Promise<void>;
  /** Aborts a task's run, as the task handle does. */
  readonly abortTask: (id: string, reason?: string) => void;
  /** Throws unless a tried agent belongs to the context that was started with it. */
  readonly assertTriedAgentBelongsTo: (agentName: string, sessionId: string) => void;
  /** Aborts a started task when the caller's start signal aborts. */
  readonly bindStartSignal: (signal: AbortSignal, id: string, settled: Promise<unknown>) => void;
  /** The refusal of a run of an agent that no catalog agent resolves. */
  readonly missingAgentError: (
    agentName: string,
    owner: string | undefined,
  ) => Promise<BureauError>;
  /** The tools a task of `agent` starting now is granted. */
  readonly toolGrantFor: (triedRun: boolean, agent: SessionAgentRun | undefined) => TaskToolGrant;
  /** The origin a tried context records once, when its session is created. */
  readonly triedOriginMetadata: (
    triedRun: boolean,
    session: AgentSession | undefined,
  ) => Record<string, string>;
  /** Tells whoever waits on a run's terminal session record that it will not be written. */
  readonly abandonTerminalSessionRecord: (runId: string) => void;
  /** A run's cost budget with the chat's spend so far. */
  readonly chatCostBudgetOf: (
    sessionAgent: SessionAgentRun,
    sessionId: string,
    session: { readonly incarnation?: string | undefined } | undefined,
  ) => Promise<NonNullable<RunOptions['costBudget']> | undefined>;
  /** Makes a wait for a run's session record last until the run's terminal save has finished. */
  readonly expectTerminalSessionRecord: (runId: string) => void;
  /** Persists a run's terminal session state, then settles the session's input. */
  readonly persistTerminalSession: (
    saveSessionUpdate: () => Promise<unknown>,
    context: {
      runId: string;
      sessionId: string;
      status: 'completed' | 'error' | 'aborted';
      /** What the run spent, for the chat's ledger (COR-1915); written before the session's save. */
      spend?: ChatRunSpend;
    },
  ) => void;
  /** A run's terminal save, pinned to the session incarnation the run started in. */
  readonly saveRunTerminalSession: (
    runId: string,
    sessionId: string,
    conversation: Conversation,
    metadata: Record<string, JSONValue>,
    agentName?: string,
    baseConversationHistory?: ConversationHistory,
  ) => Promise<AgentSession | undefined>;
  /** Appends a non-admission steering event after catching up, then applies it. */
  readonly appendThenApplySteering: (
    kv: ConditionalTextValueStore,
    sessionId: string,
    incarnation: string,
    event: Exclude<SteeringLogEvent, { type: 'admit' | 'refused' }>,
    allowExistingPromotion?: boolean,
    reservationCondition?: { readonly key: string; readonly expectedValue: string },
  ) => Promise<void>;
  /** `runtime.kv`, when this Bureau keeps durable steering. */
  readonly durableSteeringStore: () => ConditionalTextValueStore | undefined;
  /** Runs an operation after every earlier steering log operation for the session. */
  readonly enqueueSteering: <T>(sessionId: string, operation: () => Promise<T>) => Promise<T>;
  /** The session's steering gate, created on first use. */
  readonly getSessionSteeringGate: (sessionId: string) => BureauSteeringGate;
  /** Logs a run-boundary steering event and applies it once logged. */
  readonly logRunBoundarySteering: (
    sessionId: string,
    gate: BureauSteeringGate,
    event: Extract<SteeringLogEvent, { type: 'applied' | 'run-ended' }>,
  ) => void;
  /** Starts following a session's durable steering log for a run. */
  readonly pollSessionSteering: (sessionId: string, incarnation: string, runId: string) => void;
  /** Settles a run whose local handle ended with no terminal event. */
  readonly settleAbandonedRun: (sessionId: string, runId: string, activeRun: ActiveRun) => void;
  /** Watches the launch of each durable run, and says how one that did not launch ends. */
  readonly launches: Pick<RunLaunches, 'observe' | 'isOpen' | 'over' | 'whenLaunched'>;
  /** The gate through which a session's durable run receives input. */
  readonly sessionInputGateFor: (
    sessionId: string,
    runId: string,
    incarnation: string | undefined,
  ) => SessionInputGate | undefined;
  /** Settles a session's inputs once a run has ended. */
  readonly settleSessionInputsAfterRunEnd: (sessionId: string, runId: string) => Promise<void>;
  /** Tracks a session input settlement, so shutdown waits for it. */
  readonly trackSessionInputSettlement: (settling: Promise<void>) => void;
  /** The terminal checkpoint cleanup step in force when a run starts, if any. */
  readonly durableTerminalCleanup: () =>
    ((runId: string) => Promise<RunCleanupAcknowledgement>) | undefined;
  /** Applies the checkpoint retention policy to a durable run's history, once. */
  readonly runTerminalCheckpointCleanup: (runId: string) => Promise<RunCleanupAcknowledgement>;
  /** Sends a server frame to the live frame listeners. */
  readonly emitLiveFrame: (frame: ServerFrame) => void;
  /** Persists a pending approval override, retrying a failed write. */
  readonly persistPendingApprovalOverrideWithRetry: (
    sessionId: string,
    reviewId: string,
    approval: Extract<PendingReview, { kind: 'tool-approval' }>['approval'],
  ) => Promise<boolean>;
  /** Forgets a terminal run's review state. */
  readonly releaseTerminalRunReviewState: (runId: string) => void;
  /** Runs and clears a run's registered stream listeners. */
  readonly disposeRegisteredStreamListeners: (listeners: Array<() => void>) => void;
}

/** A chat as one read of it found it. */
interface ChatAsRead {
  readonly incarnation?: string | undefined;
  readonly conversationHistory: { readonly ids: readonly unknown[] };
}

/** Whether a chat holds any message yet. */
function hasWords(chat: ChatAsRead | null | undefined): boolean {
  return (chat?.conversationHistory.ids.length ?? 0) > 0;
}

/**
 * What a start whose agent did not resolve throws, past a missing agent and one with no resolver:
 * the resolver's own failure, or (COR-2230) a drift. A start names no recorded definition, so it
 * has nothing to drift from; the case only keeps the resolution union narrowed, and a run that did
 * reach it would be refused as recovery refuses it.
 */
function ordinaryRunProvenance(
  origin: TaskOrigin,
  agentName: string,
  runId: string,
): string | null {
  return !Object.hasOwn(origin, 'reviewedTool') && !agentName.startsWith('reviewed:')
    ? runId
    : null;
}

function assertReservedStartCapability(
  reservation: (CreateRunRequest & SessionTaskFields)['reservation'],
  durable: BureauCore<AgentDefinitions>['runtime']['durable'],
  ownership: BureauCore<AgentDefinitions>['options']['durableOwnership'],
): void {
  if (
    reservation !== undefined &&
    !reservedStartCapability(durable, ownership).reservedStartsSupported
  )
    throw new BureauError('Reserved starts require durable workflow-lease ownership', 'CONFLICT');
}

function reservedMetadata(
  reservation: (CreateRunRequest & SessionTaskFields)['reservation'],
  runId: string,
) {
  return reservation === undefined
    ? {}
    : { reservedStartFence: reservation.fence, reservedStartRunId: runId };
}

function reservedDurableFlags(reservation: (CreateRunRequest & SessionTaskFields)['reservation']) {
  return reservation === undefined
    ? { tags: [] as string[] }
    : { tags: ['weft:reserved-start'], adoptReserved: true as const };
}

function unresolvedStart(
  agentName: string,
  resolution: Extract<
    SessionAgentRunResolution,
    { status: 'resolver-failed' | 'definition-drifted' }
  >,
): unknown {
  return resolution.status === 'resolver-failed'
    ? resolution.error
    : new BureauError(describeDefinitionDrift(agentName, resolution.drift), 'CONFLICT');
}

/**
 * COR-2429 — what a start on an existing chat tells the agent resolver: the command id it carries
 * and whether it brings input of its own, as `review-continuation` evidence, which
 * `admitsRunOnDisabledAgent` alone judges (only the continuation of a decided tool approval of a
 * run of this chat proceeds on a disabled agent). A start with no command id, or on no chat, gives
 * none, and is a new run.
 */
function continuationRecord(
  sessionId: string,
  session: AgentSession | undefined,
  request: {
    readonly runCreationRequestId?: string | undefined;
    readonly message?: unknown;
    readonly inputParts?: unknown;
    readonly appendMessages?: readonly unknown[] | undefined;
  },
): CatalogRunRecordedDefinition | undefined {
  if (session === undefined || request.runCreationRequestId === undefined) return undefined;
  return {
    agentDefinitionHash: undefined,
    startedEvidence: {
      kind: 'review-continuation',
      sessionId,
      commandId: request.runCreationRequestId.trim(),
      bringsInput:
        request.message !== undefined ||
        request.inputParts !== undefined ||
        (request.appendMessages?.length ?? 0) > 0,
      owedRunIds: owedRunsOf(session.metadata),
    },
  };
}

/**
 * COR-3134 — the session agent of a context whose agent is external. Bureau drives no model for it,
 * so its `generate` refuses and its toolbox is empty; they exist so a session run composes as it
 * does for any agent, and the run is then handed to the runner instead of `createActiveRun`.
 */
function externalSessionAgent(agentName: string, agent: object): SessionAgentRun {
  const profile = readGenerationProfile(agent);
  const agentBinding = readFileAgentBinding(agent);
  return {
    agentName,
    // COR-3265: what recovery rebuilds the run's agent from.
    ...(agentBinding === undefined ? {} : { agentBinding }),
    options: {
      generate: async () => {
        throw new Error(`Agent "${agentName}" runs outside Bureau and generates no model turn.`);
      },
      toolbox: createToolbox([]),
      conversation: createConversationHistory(),
      runId: '',
      sessionId: '',
    },
    definitionRevision: profile.revision,
    agentResolvesGuardrails: false,
    generationMode: profile.mode,
    instructions: undefined,
  };
}

/** Notifies an internal caller only after the session save that named its allocated run. */
function notifySessionSaved(
  request: SessionTaskFields,
  runId: string,
  session: AgentSession | undefined,
): void {
  if (session !== undefined) request.onSessionSaved?.(runId, session);
}

/**
 * A start found this process deleting its session, at a point where it can't wait to read whose the
 * session was. `createRunFromRequest` answers with what the caller may be told (COR-3729).
 */
class SessionBeingDeletedError extends BureauError {
  constructor(sessionId: string) {
    super(`Session "${sessionId}" not found`, 'NOT_FOUND');
  }
}

/** What a start whose session save failed with `error` is refused with; any other error is itself. */
function saveConflictRefusal(
  error: unknown,
  sessionId: string,
  requestedAgentName: string | undefined,
): unknown {
  // COR-718: a save that lost the race to create the session is refused as a session that is not
  // there, exactly as the preflight check refuses one.
  if (error instanceof SessionOwnerConflictError)
    return new BureauError(`Session "${sessionId}" not found`, 'NOT_FOUND');
  if (!(error instanceof SessionAgentConflictError)) return error;
  // COR-1577: a save that lost the race to bind the session to an agent is refused as the preflight
  // check refuses a run naming another agent, before the run executes. A run that named no agent
  // started on the default one before it saw the session, so it must not be told it named `bureau`.
  return new BureauError(
    requestedAgentName === undefined
      ? `Session "${sessionId}" was bound to agent "${error.boundAgentName}" by ` +
          `another run while this run, which named no agent, was starting on the ` +
          `default agent "${error.requestedAgentName}". Retry to continue the session.`
      : error.message,
    'BAD_REQUEST',
  );
}

/** Builds the run creation functions of one Bureau. Synchronous, and registers nothing. */
export function createRunCreation<D extends AgentDefinitions>(
  core: BureauCore<D>,
  peers: RunCreationPeers,
) {
  const {
    workspace,
    runtimeServices,
    displayClock,
    store,
    emitter,
    runEventFeeds,
    runOutcomeDetails,
    lateDecisions,
    runSessionIdentifiers,
    runSessionIncarnations,
    runtime,
    diagnose,
    configureChildWaitServices,
    activeRuns,
    erroredActiveRuns,
    runsStoppedByShutdown,
    runToolboxes,
    runToolboxesByRunId,
    runScopedContexts,
    runHookPlans,
    pendingApprovalOverrides,
    runAttribution,
    steeringRunIncarnations,
    runRequestContexts,
    isTransportIssuedAuthority,
    inFlightSessionDeletions,
  } = core;

  function chatSemanticEventsFor(origin: TaskOrigin, sessionId: string) {
    const exporter = core.options.chatSemanticEventExporter;
    if (origin.kind === 'chat' && exporter !== undefined)
      return { exporter, scope: core.bureauId, sessionId };
    return undefined;
  }

  const requireLedgerForRequest = (request: CreateRunRequest): void => {
    if (request.runCreationRequestId !== undefined) requireRunCreationLedger();
  };

  /**
   * COR-3729 — how a start in `sessionId` by `owner` is refused when the session is deleted, or is
   * being deleted in this process: its owner of record is told so, and anyone else that there is no
   * such session. `undefined` when nothing deleted it.
   */
  const deletionRefusal = async (
    sessionId: string,
    owner: string,
  ): Promise<BureauError | undefined> => {
    const tombstone =
      runtime.kv === undefined ? undefined : await readContextTombstone(runtime.kv, sessionId);
    if (tombstone !== undefined) return deletedContextRefusal(sessionId, owner, tombstone);
    if (!inFlightSessionDeletions.has(sessionId)) return undefined;
    // The deletion waits for the session's lease before it records itself.
    const session = await runtime.sessionStore?.load(sessionId);
    return session !== undefined && resolveSessionOwner(session.metadata) === owner
      ? new ContextDeletedError(sessionId)
      : new BureauError(`Session "${sessionId}" not found`, 'NOT_FOUND');
  };

  const rejectDeletingSession = async (sessionId: string, owner: string): Promise<void> => {
    const refusal = await deletionRefusal(sessionId, owner);
    if (refusal !== undefined) throw refusal;
  };

  /** What a start that failed with `error` is refused with, for a caller that is `owner`. */
  const startRefusal = async (
    error: unknown,
    sessionId: string,
    owner: string,
    requestedAgentName: string | undefined,
  ): Promise<unknown> => {
    if (!(error instanceof SessionBeingDeletedError))
      return saveConflictRefusal(error, sessionId, requestedAgentName);
    try {
      return (await deletionRefusal(sessionId, owner)) ?? error;
    } catch {
      // Whose the session was can't be read, so the start is told no more than that it is not there.
      return error;
    }
  };

  const assertRunCreationStillOpen = (sessionId: string): void => {
    core.assertRunAdmissionOpen('run');
    if (inFlightSessionDeletions.has(sessionId)) throw new SessionBeingDeletedError(sessionId);
  };

  /**
   * COR-3134 — the contexts of external agents that have a turn in this process, by context, to the
   * run that holds it. An external run lives in one process, so the fence is in memory: it is taken
   * before the context is written and given back once the turn's end is recorded. Shared with the
   * reader of a context's liveness, which asks it while a record of the run may not exist yet.
   */
  const externalTurnSlots = () => externalTurnSlotsOf(core.tasks);

  /**
   * A hold on a context's one external turn, released when the function that took it leaves unless
   * the run it started has taken it over with {@link keep}.
   */
  function holdExternalTurnSlot() {
    let held: { readonly sessionId: string; readonly runId: string } | undefined;
    let kept = false;
    return {
      /** Takes the context for `runId`, or refuses: one turn at a time. No awaits between check and take. */
      claim(sessionId: string, runId: string): void {
        if (externalTurnSlots().has(sessionId)) {
          throw new BureauError(
            `Context "${sessionId}" already has a turn running, and its agent runs one at a time.`,
            'CONFLICT',
          );
        }
        externalTurnSlots().set(sessionId, runId);
        held = { sessionId, runId };
      },
      /** The run owns the hold from here: it is released when the run settles. */
      keep(): void {
        kept = true;
      },
      [Symbol.dispose](): void {
        if (kept || held === undefined) return;
        const slots = externalTurnSlots();
        if (slots.get(held.sessionId) === held.runId) slots.delete(held.sessionId);
      },
    };
  }

  /**
   * Takes the context's one external turn for `runId` and reads the state the runner left, or does
   * nothing for an agent that is not external. The take has no await between its check and its
   * write, and comes before anything of the context is written: a start that loses throws having
   * started no runner turn, and gives back the receipt it claimed. An exact retry of a command was
   * answered before this point.
   *
   * The context is read again once it is ours, and the start goes on with that read: a turn that
   * held the context while this start first read it has recorded its end by the time it gives the
   * context up, so the history this turn's runner gets holds every earlier turn's answer, and the
   * state is the one that turn left. Nothing is read again for an agent that is not external.
   */
  async function claimExternalTurn(
    externalRunner: ExternalRunner | undefined,
    externalTurn: ReturnType<typeof holdExternalTurnSlot>,
    loaded: Awaited<ReturnType<RunCreationPeers['loadConversation']>>,
    sessionId: string,
    runId: string,
    ledgerClaim: Parameters<typeof releaseRunCreationClaim>[0],
  ): Promise<
    Awaited<ReturnType<RunCreationPeers['loadConversation']>> & { state: JSONValue | undefined }
  > {
    if (externalRunner === undefined) return { ...loaded, state: undefined };
    try {
      externalTurn.claim(sessionId, runId);
      const fresh = await peers.loadConversation(sessionId);
      const previousRun = fresh.session?.metadata['lastRunId'];
      const previousTask =
        typeof previousRun === 'string' ? await core.tasks.record(previousRun) : undefined;
      if (previousTask?.externalCheckpoint !== undefined && previousTask.settled === undefined) {
        throw new BureauError('The previous turn is waiting to be restored.', 'CONFLICT');
      }
      return { ...fresh, state: savedRunnerState(fresh.session?.metadata, externalRunner) };
    } catch (refusal) {
      await releaseRunCreationClaim(ledgerClaim, refusal);
      throw refusal;
    }
  }

  /**
   * What drives a run: the durable engine, as a workflow, or this process, for an in-memory run and
   * for the turn of an external agent, which is never a workflow.
   */
  function isDrivenByDurableEngine(externalRunner: ExternalRunner | undefined): boolean {
    return runtime.durable !== undefined && externalRunner === undefined;
  }

  /** The run of an external agent's turn: the runner's, on the same run surface as any other. */
  function createExternalRun(
    externalRunner: ExternalRunner,
    turn: Omit<ExternalActiveRunOptions, 'message' | 'sessionInput'> & {
      readonly message: ExternalActiveRunOptions['message'] | undefined;
      /** The text the start was made with, for a start that carries no message of its own. */
      readonly fallbackMessage: ExternalActiveRunOptions['message'];
      readonly conversation: Conversation;
      readonly runSessionInputGate: ExternalActiveRunOptions['sessionInput'];
    },
  ): ActiveRun {
    const { runSessionInputGate, fallbackMessage, message, ...options } = turn;
    const { runId, sessionId } = options;
    const baseHistory = options.conversation.current;
    const detaching =
      runId === undefined ||
      sessionId === undefined ||
      externalRunner.resumeTurn === undefined ||
      runtime.kv === undefined
        ? undefined
        : new AbortController();
    const activeRun = createExternalActiveRun(externalRunner, {
      ...options,
      message: message ?? fallbackMessage,
      approvals: core.childApprovals.gate,
      ...(runSessionInputGate === undefined ? {} : { sessionInput: runSessionInputGate }),
      ...(runtime.durable === undefined
        ? {}
        : { checkpointStore: runtime.durable.checkpointStore }),
      ...(detaching === undefined || runId === undefined || sessionId === undefined
        ? {}
        : {
            detaching: detaching.signal,
            async onProgress(state: JSONValue | undefined, conversation: Conversation) {
              const incarnation = runSessionIncarnations.get(runId);
              if (incarnation === undefined) return;
              await peers.saveSession(
                sessionId,
                conversation,
                runnerStateMetadata(externalRunner, state),
                options.agentName,
                baseHistory,
                incarnation,
                undefined,
                true,
                (current) => {
                  if (current?.metadata['lastRunId'] !== runId) {
                    throw new BureauError('The external run is no longer current.', 'CONFLICT');
                  }
                },
              );
            },
            async onCheckpoint(state: JSONValue | undefined, nextStep: number) {
              await core.tasks.saveExternalCheckpoint(
                runId,
                state === undefined ? undefined : { state, nextStep },
              );
              if (state === undefined) core.detachableExternalRuns.delete(activeRun);
              else core.detachableExternalRuns.set(activeRun, detaching);
            },
          }),
      runtime: runtimeServices,
      displayClock,
    });
    if (detaching !== undefined && options.recoveryCheckpoint !== undefined) {
      core.detachableExternalRuns.set(activeRun, detaching);
    }
    return activeRun;
  }

  function settleIfAbandoned(sessionId: string, runId: string, activeRun: ActiveRun): void {
    if (core.detachableExternalRuns.get(activeRun)?.signal.aborted !== true) {
      peers.settleAbandonedRun(sessionId, runId, activeRun);
    }
    // A run that did not launch here holds nothing here, whichever host has it now.
    if (peers.launches.isOpen(runId)) {
      activeRuns.delete(activeRun);
      core.flowController?.settle(runId);
    }
    peers.launches.over(runId);
  }

  function observeLaunch({ a2aTask }: SessionTaskFields, runId: string, contextId: string) {
    return peers.launches.observe({ runId, contextId, a2aTask: a2aTask?.(runId) });
  }

  /**
   * The run now owns its context's one turn. It gives it back once the turn's end is recorded in
   * the session, not when it settles: a next turn started in between would read the runner's
   * state from before this one left its own. Does nothing for an agent that is not external.
   */
  function keepExternalTurnUntilRecorded(
    externalRunner: ExternalRunner | undefined,
    externalTurn: ReturnType<typeof holdExternalTurnSlot>,
    activeRun: ActiveRun,
    sessionId: string,
    runId: string,
  ): void {
    if (externalRunner === undefined) return;
    externalTurn.keep();
    detachBestEffortPromise(
      activeRun.result
        .catch(() => undefined)
        .then(() => core.terminalSessionRecords.get(runId))
        .catch(() => undefined)
        .finally(() => {
          const slots = externalTurnSlots();
          if (slots.get(sessionId) === runId) slots.delete(sessionId);
        }),
    );
  }

  /** Rejoins the original external task after its process lease lapses. */
  async function recoverExternalRun(
    record: TaskRecord,
    lease: { readonly key: string; readonly expected: string | null },
  ): Promise<ExternalRecovery> {
    const { taskId: runId, contextId: sessionId, agentName, owner, externalCheckpoint } = record;
    if (
      record.external !== true ||
      agentName === null ||
      typeof externalCheckpoint !== 'object' ||
      externalCheckpoint === null ||
      !Object.hasOwn(externalCheckpoint, 'state') ||
      !Number.isSafeInteger(externalCheckpoint.nextStep) ||
      externalCheckpoint.nextStep < 1
    )
      return 'not-applicable';

    using externalTurn = holdExternalTurnSlot();
    if (core.runAdmissionClosed || externalTurnSlots().has(sessionId)) return 'lost-race';
    externalTurn.claim(sessionId, runId);
    const { session, conversation } = await peers.loadConversation(sessionId);
    if (
      session === undefined ||
      session.incarnation !== record.incarnation ||
      session.agentName !== agentName ||
      session.metadata['lastRunId'] !== runId ||
      sessionArchivedAtOf(session.metadata) !== null ||
      !isSessionAuthorityAuthorized(session.metadata, owner)
    )
      return 'not-applicable';

    const current = await core.agentCatalog.findToStart(agentName);
    if (core.agentCatalog.isDisabled(agentName)) return 'not-applicable';
    const resumed = await externalRunAgent(core.fileAgents, agentName, runId, current);
    if (resumed !== undefined && 'refused' in resumed) return resumed;
    const agent = resumed?.agent;
    const runner = externalRunnerOf(agent);
    if (agent === undefined || runner?.resumeTurn === undefined) return 'not-applicable';
    if (core.runAdmissionClosed) return 'lost-race';
    if (!(await core.tasks.claimExternalTask(record, lease))) return 'lost-race';

    const baseHistory = conversation.current;
    let lastState = savedRunnerState(session.metadata, runner);
    const activeRun = createExternalRun(runner, {
      runId,
      sessionId,
      agentName,
      owner,
      message: undefined,
      fallbackMessage: '',
      conversation,
      state: lastState,
      recoveryCheckpoint: externalCheckpoint.state,
      firstStep: externalCheckpoint.nextStep,
      onState: (state) => {
        lastState = state;
      },
      runSessionInputGate: peers.sessionInputGateFor(sessionId, runId, record.incarnation),
    });
    activeRuns.add(activeRun);
    runSessionIdentifiers.set(activeRun, sessionId);
    runSessionIncarnations.set(runId, record.incarnation);
    runAttribution.set(
      runId,
      chatRunAttribution(agentName, owner, externalSessionAgent(agentName, agent)),
    );
    peers.expectTerminalSessionRecord(runId);

    const disposeFrame = createRunFrameForwarder(
      runId,
      activeRun,
      (frame) => peers.emitLiveFrame({ type: 'run-envelope', runId, frame }),
      { clock: runtimeServices.clock.now },
    );
    const disposeEvents = attachRunEventFeed(runId, activeRun, runEventFeeds, {
      now: runtimeServices.clock.now,
      outcomeDetails: runOutcomeDetails,
      onError: (cause) =>
        diagnose({
          level: 'error',
          scope: 'event-feed',
          message: `[bureau] Could not record a recovered external event for run "${runId}".`,
          cause,
        }),
    });
    activeRun.once('run.completed', (event) => {
      const status = isFailureFinishReason(event.finishReason) ? 'error' : 'completed';
      peers.persistTerminalSession(
        () =>
          peers.saveRunTerminalSession(
            runId,
            sessionId,
            event.conversation,
            {
              lastRunId: runId,
              lastRunStatus: status,
              lastFinishReason: event.finishReason,
              ...(status === 'error' ? { lastError: serializeUnknownError(event.error) } : {}),
              ...runnerStateMetadata(runner, lastState),
            },
            agentName,
            baseHistory,
          ),
        { runId, sessionId, status, spend: { agentName, owner, costEstimate: event.costEstimate } },
      );
    });
    activeRun.once('run.aborted', (event) => {
      peers.persistTerminalSession(
        () =>
          peers.saveRunTerminalSession(
            runId,
            sessionId,
            event.conversation,
            {
              lastRunId: runId,
              lastRunStatus: 'aborted',
              lastFinishReason: 'aborted',
              lastRunEndReason: runsStoppedByShutdown.has(activeRun)
                ? SESSION_END_REASON_HOST_STOPPED
                : null,
              ...runnerStateMetadata(runner, lastState),
            },
            agentName,
            baseHistory,
          ),
        {
          runId,
          sessionId,
          status: 'aborted',
          spend: { agentName, owner, costEstimate: event.costEstimate },
        },
      );
    });
    detachBestEffortPromise(
      activeRun.result.finally(() => {
        activeRuns.delete(activeRun);
        peers.disposeRegisteredStreamListeners([disposeFrame, disposeEvents]);
        peers.releaseTerminalRunReviewState(runId);
        peers.abandonTerminalSessionRecord(runId);
      }),
    );

    keepExternalTurnUntilRecorded(runner, externalTurn, activeRun, sessionId, runId);
    store.register(activeRun, runId);
    return 'recovered';
  }

  /** Who started a run and what it takes up, read before the first await of its start. */
  interface TakenUp {
    readonly startedBy: string | undefined;
    readonly continuesRunId: string | undefined;
    readonly commandId: string | undefined;
  }

  /** The run a start takes up: the one it says, or the one its command names. */
  function runTakenUp(takenUp: TakenUp, sessionId: string): string | undefined {
    const { continuesRunId, commandId } = takenUp;
    return (
      continuesRunId ??
      continuedRunOf(typeof commandId === 'string' ? commandId.trim() : commandId, sessionId)
    );
  }

  /** Resolves the session-bound agent before a run has claimed any durable state. */
  async function resolveSessionStart(
    sessionId: string,
    session: AgentSession | undefined,
    request: CreateRunRequest & SessionTaskFields,
    owner: string,
    runId: string,
    takenUp: TakenUp,
  ): Promise<{
    agentName: string;
    sessionAgent: SessionAgentRun;
    triedRun: boolean;
    /** Set when the agent is external: the runner that runs the turn instead of Bureau. */
    externalRunner?: ExternalRunner;
  }> {
    if (session && !isSessionAuthorityAuthorized(session.metadata, owner)) {
      throw new BureauError(`Session "${sessionId}" not found`, 'NOT_FOUND');
    }
    const agentName = resolveRunAgentName(sessionId, session, request.agentName);
    // COR-3235: a turn is looked up as whoever it runs for.
    if (core.isAgentWithheld !== undefined && (await core.isAgentWithheld(owner, agentName))) {
      throw await peers.missingAgentError(agentName, owner);
    }
    if (
      agentName.startsWith('reviewed:') &&
      (!isTrustedReviewedOrigin(request.origin) || request.origin.reviewedTool.agent !== agentName)
    ) {
      throw new BureauError('Reviewed tool agent not found', 'NOT_FOUND');
    }
    const triedRun = isTryAgentName(agentName);
    if (triedRun) peers.assertTriedAgentBelongsTo(agentName, sessionId);
    // COR-3134 — an external agent's turns come from its runner, not from a definition Bureau
    // resolves. Read without a wait first, so an ordinary run takes no extra turn; an external one
    // then confirms it is still enabled, and otherwise falls through to resolve as missing.
    const known = triedRun
      ? core.tryAgents.find(agentName, owner)
      : core.agentCatalog.find(agentName);
    const knownRunner = externalRunnerOf(known);
    if (knownRunner !== undefined) {
      const startable = triedRun ? known : await core.agentCatalog.findToStart(agentName);
      if (startable !== undefined && externalRunnerOf(startable) === knownRunner) {
        const byPerson =
          recordedStarter(request.startedBy, owner) === undefined &&
          request.approvalChanges !== 'stricter';
        if (!byPerson) {
          const folder = await workingFolderRefusal(
            knownRunner.directory,
            core.options.overlapsOwnFolder,
          );
          if (folder !== undefined) throw new BureauError(folder, 'BAD_REQUEST');
        }
        return {
          agentName,
          sessionAgent: externalSessionAgent(agentName, startable),
          triedRun,
          externalRunner: knownRunner,
        };
      }
    }
    const resolution = await runtime.resolveSessionAgentRun(
      agentName,
      runId,
      owner,
      continuationRecord(sessionId, session, request),
      { sessionId, metadata: session?.metadata },
    );
    if (resolution.status === 'missing-agent') {
      throw await peers.missingAgentError(agentName, owner);
    }
    if (resolution.status === 'not-durable-capable') {
      throw new BureauError(
        `Agent "${agentName}" cannot run in a session: it exposes no definition resolver.`,
        'UNSUPPORTED_CAPABILITY',
      );
    }
    if (resolution.status !== 'resolved') throw unresolvedStart(agentName, resolution);
    const sessionAgent = resolution.run;
    // COR-3670: what the run's first step would be refused for, before anything of it is stored.
    const refusal = await core.workRefusalOf(agentName, owner, async () => {
      const takesUp = runTakenUp(takenUp, sessionId);
      const written =
        session === undefined || !hasWords(session)
          ? undefined
          : await core.runContributors.chats.contributorsOf(sessionId, session.incarnation ?? '');
      return combineContributions(
        await core.runContributors.starterContribution(takenUp.startedBy, runId),
        takesUp === undefined || takesUp === runId
          ? []
          : await core.runContributors.recordedContribution(takesUp),
        written === undefined ? [] : written.known ? written.people : undefined,
      );
    });
    if (refusal !== undefined) throw new BureauError(refusal, 'NOT_FOUND');
    return { agentName, sessionAgent, triedRun };
  }

  /**
   * COR-3422 — records who shaped run `runId`: who started it, the editors of the definition it
   * was resolved from, and everyone on the run it takes up, which is the stopped turn a resume
   * continues or the run whose decided approvals a review continuation answers.
   */
  async function recordRunContributors(
    runId: string,
    sessionId: string,
    agentName: string,
    sessionAgent: SessionAgentRun,
    takenUp: TakenUp,
  ): Promise<void> {
    await core.runContributors.begin(
      runId,
      combineContributions(
        await core.runContributors.starterContribution(takenUp.startedBy, runId),
        await core.agentContributors(definitionUseOf(agentName, sessionAgent), runId),
      ),
      runTakenUp(takenUp, sessionId),
    );
  }

  /**
   * COR-3235 — everyone on the run joins the chat before the save puts their words in it. A chat
   * with no words yet is opened, and sealed once the save has given it its incarnation.
   * `beforeSave` is the chat read before the save; `duringSave` sees it inside the save's update.
   */
  async function joinChatBeforeSave(
    runId: string,
    sessionId: string,
    beforeSave: ChatAsRead | null | undefined,
  ): Promise<{
    duringSave: (current: ChatAsRead | null | undefined) => void;
    afterSave: (saved: { readonly incarnation: string } | undefined) => Promise<void>;
  }> {
    const chatHadWords = hasWords(beforeSave);
    if (runtime.sessionStore !== undefined) {
      const current = chatIncarnationFrom(runtime.sessionStore, sessionId);
      await core.runContributors.joinChat(runId, sessionId, beforeSave, current);
    }
    return {
      duringSave: (current) => {
        // The people were recorded for the chat read before the save, not one made since.
        if (beforeSave && current && current.incarnation !== beforeSave.incarnation) {
          throw new BureauError('The session was replaced while the run started.', 'CONFLICT');
        }
      },
      afterSave: async (saved) => {
        // A chat that had no words has the record this start opened, which its save seals.
        if (chatHadWords || saved === undefined) return;
        await core.runContributors.chats.seal(sessionId, saved.incarnation);
      },
    };
  }

  /**
   * COR-3422 — the record goes with a run that never was. A reserved id is retried under the same
   * name, and its retry adds to the record instead.
   */
  async function forgetRunContributors(runId: string, reservation: unknown): Promise<void> {
    if (reservation === undefined) await core.runContributors.forget(runId);
  }

  async function createRunFromRequest(
    request: CreateRunRequest & SessionTaskFields,
  ): Promise<CreatedRunSummary> {
    // COR-3134 — the hold on an external context's one turn; any refusal or failure below that
    // leaves this function lets it go, and a started run takes it over.
    using externalTurn = holdExternalTurnSlot();
    validateCreateRunRequest(request);
    // COR-718 — the owner of record: stored once, below, and unchanged afterward. A
    // host that states no principal owns the run as `anonymous:local`; one that
    // states anything but text is refused here, before anything is persisted.
    const owner = ownerFromPrincipal(request.principal, toBadRequest);
    core.assertRunAdmissionOpen('run');
    // COR-3422 — who started it and what it takes up, read before the first await.
    const takenUp = {
      startedBy: request.principal,
      continuesRunId: request.continuesRunId,
      commandId: request.runCreationRequestId,
    };

    requireLedgerForRequest(request);
    assertReservedStartCapability(
      request.reservation,
      runtime.durable,
      core.options.durableOwnership,
    );

    const sessionId =
      request.reservation?.sessionId ??
      request.sessionId?.trim() ??
      runtimeServices.identifiers.next('session');
    // COR-1481 — a context being deleted takes no new task: it reads as one that does
    // not exist, until the deletion has committed and the id may name a new incarnation.
    if (inFlightSessionDeletions.has(sessionId)) await rejectDeletingSession(sessionId, owner);
    const runId = request.reservation?.runId ?? runtimeServices.identifiers.next('run');
    // The text that stands for the request where only text fits: flow control,
    // and the session's `lastUserMessage`.
    const requestText = requestTextOf(request);

    // COR-1577 — which agent this run is. A session is bound to the agent of the run that
    // created it, so an existing session decides; a new one takes the named agent, or the
    // default `bureau`. Every refusal here lands before anything is persisted.
    // Read again, for an external agent, once its context is claimed (`claimExternalTurn`).
    let { session, conversation } = await peers.loadConversation(sessionId);
    const resumingReservedSession =
      request.reservation !== undefined && session?.metadata['lastRunId'] === runId;
    if (request.reservation !== undefined && session !== undefined && !resumingReservedSession)
      throw new BureauError('Reserved session belongs to another run', 'CONFLICT');
    let baseConversationHistory = conversation.current;
    rejectUnopenableNewSessionIdentifier('"sessionId"', sessionId, session !== undefined);

    const { agentName, sessionAgent, triedRun, externalRunner } = await resolveSessionStart(
      sessionId,
      session,
      request,
      owner,
      runId,
      takenUp,
    );
    // COR-1867 — where the task came from, as its record and its run's `origin:<kind>` tag keep
    // it. A chat's identifiers are this start's own, never the caller's.
    const taskOrigin: TaskOrigin = taskOriginOfStart(request.origin, {
      sessionId,
      agentName,
      owner,
    });
    // Request beats agent, and agent beats Bureau, for what the run is seeded and capped with.
    const effectiveSystemPrompt = sessionAgent?.instructions ?? runtime.systemPrompt;
    const effectiveMaximumSteps = sessionAgent?.options.maximumSteps ?? runtime.maximumSteps;
    const effectiveMaximumTokens = sessionAgent?.options.maximumTokens;
    // COR-1915 — the agent's `limits.cost.chat` is measured against what the chat's earlier
    // runs spent. It is read here, before anything is persisted, so a chat whose spend cannot be
    // read refuses the run instead of starting it unmeasured. The run is told the total once and
    // is stopped by it only before its first step. Two runs that start together both read the
    // total as it is: the owner's decision is that the NEXT run stops, not one that has begun.
    const chatCostBudget = await peers.chatCostBudgetOf(sessionAgent, sessionId, session);
    const requestContext = await bindRunWorkspaceAuthority(
      workspace,
      normalizeRunRequestContext(
        request.requestContext,
        runId,
        sessionId,
        agentName,
        request.principal,
      ),
      owner,
    );
    if (request.reservation !== undefined && request.requestContext === undefined)
      throw new BureauError('Reserved starts require current request authority.', 'CONFLICT');
    if (request.reservation !== undefined || isTransportIssuedAuthority(requestContext)) {
      if (!core.requestAuthorityValidator) {
        throw new BureauError(
          'Cannot create run: transport-issued request authority cannot be validated.',
          'CONFLICT',
        );
      }
      if (!(await core.requestAuthorityValidator(requestContext))) {
        throw new BureauError(
          'Cannot create run: request authority is no longer current.',
          'CONFLICT',
        );
      }
    }

    // AB-13 — admit BEFORE any session/runtime work: createRun returns
    // synchronously right after the run starts (it does not await
    // completion), so admission is a synchronous pre-gate — over-cap or
    // rate-limited or duplicate triggers are rejected outright, not queued.
    // COR-690: re-checked here because the authority validation above awaits,
    // and `shutdown()` may have started during it.
    core.assertRunAdmissionOpen('run');
    // COR-424 — a request naming a run-creation request id consults the
    // command ledger before flow control, so an exact retry replays the
    // original run instead of being admitted, or rejected, as new work. A
    // fresh claim is settled exactly once below: completed with the run's
    // summary once it is durably started, or released when no run results.
    // The payload digest takes every default at the value this run will use,
    // so a retry that spells out a default it first omitted is the same
    // command. The session is the one the request names: an omitted session
    // is minted afresh per attempt, so its minted id cannot be part of it.
    const ledgerAttempt =
      request.runCreationRequestId === undefined
        ? undefined
        : await requireRunCreationLedger().begin({
            // A run creation request id requires an explicit `principal`, so this is
            // exactly the owner the run records, and the caller a receipt replays to
            // is the principal that owns the run. The `''` is unreachable.
            callerId: request.principal ?? '',
            // The agent the run is, not the one the caller stated: a retry that spells out
            // the agent an omitted name inherited is the same command, and
            // `locateRunCreationReceipt` resolves it the same way.
            agentName,
            requestId: request.runCreationRequestId.trim(),
            payloadDigest: digestRunCreationPayload({
              agentName,
              input: serializeTaskInput(request.taskInput ?? legacyTaskInputOf(request)),
              contextId: request.sessionId?.trim(),
              requestContext:
                request.reservation === undefined
                  ? serializeTaskRequestContext(request.requestContext)
                  : serializeReservedTaskRequestContext(request.requestContext),
            }),
            claim: {
              runId,
              sessionId,
              ...(request.reservation === undefined
                ? {}
                : { reservationFence: request.reservation.fence }),
            },
          });
    if (ledgerAttempt?.kind === 'replay') return ledgerAttempt.result;
    const ledgerClaim = ledgerAttempt;
    if (request.reservation !== undefined) {
      if (ledgerClaim === undefined) throw new Error('Reserved start requires a durable ledger');
      await ledgerClaim.assertCurrent();
    }
    // COR-2285 — an archived context takes no new task. Decided after the ledger, so an exact
    // retry of a task started before the archive still replays it, and after the owner check, so
    // another owner's archived context reads as one that does not exist. The save below decides it
    // again inside its atomic update, against an archive that commits meanwhile.
    await refuseArchivedContext(session, sessionId, ledgerClaim);
    // COR-3729 — a deleted context's ID takes no task either, decided in the same place for the
    // same reasons. The save below decides it again: the session store creates nothing under it.
    if (request.sessionId !== undefined || request.reservation !== undefined)
      await refuseDeletedContext(sessionId, owner, ledgerClaim);
    // COR-3134 — one turn at a time on an external agent's context. Taken here, with no await
    // between the check and the take, and before anything of the context is written: a start that
    // loses throws having started no runner turn. An exact retry of a command was answered above.
    const claimed = await claimExternalTurn(
      externalRunner,
      externalTurn,
      { session, conversation },
      sessionId,
      runId,
      ledgerClaim,
    );
    const runnerState = claimed.state;
    ({ session, conversation } = claimed);
    baseConversationHistory = conversation.current;
    /** The last state the runner yielded this turn; written to the session when the turn ends. */
    let lastRunnerState: JSONValue | undefined;
    // What drives the run: the durable engine as a workflow, or in this process (an in-memory
    // run, or the turn of an external agent, which is never a workflow).
    const drivenByDurableEngine = isDrivenByDurableEngine(externalRunner);
    if (core.flowController) {
      const decision = core.flowController.admit({
        runId,
        agentName,
        source: 'api',
        message: requestText,
        sessionId,
        ...(request.principal !== undefined ? { principal: request.principal } : {}),
      });
      if (!decision.allowed) {
        const rejection = new BureauError(
          `Run rejected by flow control policy (${decision.reason})`,
          'RATE_LIMITED',
        );
        await releaseRunCreationClaim(ledgerClaim, rejection);
        throw rejection;
      }
    }

    // AB-13 — everything below stays INLINE in this same function (not a
    // separately-awaited helper): an extra `await helper(...)` layer would
    // add a microtask hop before `createRun` resolves back to the caller,
    // shifting how much of the in-memory loop's own internal scheduling has
    // run by the time a caller can first call `abortRun()` — existing
    // abort-timing tests depend on that not moving. try/catch alone adds no
    // such hop, so it is the release mechanism here.
    //
    // AB-361 review (codex P2 PRRT_kwDORvupsc6ga0TX): distinguishes the
    // catch block's two reachable cases below — set true the moment
    // `store.register` succeeds, so a durable-write failure that happens
    // AFTER registration (this run is already a terminal FAILED run other
    // callers can see via `listRuns()`/`getRun()`) does not fall through
    // the SAME `runAttribution.delete(runId)` cleanup a genuinely
    // never-registered run needs.
    let registeredForRecovery = false;
    // COR-1524: whether this run holds a snapshot reference that nothing else will settle if the
    // run never registers.
    let heldAgentReference = false;
    let created: RunSummary;
    try {
      if (!session) {
        if (effectiveSystemPrompt) {
          conversation.appendSystemMessage(effectiveSystemPrompt);
        }
      }

      if (!resumingReservedSession) {
        if (request.message !== undefined) conversation.appendUserMessage(request.message);
        if (request.inputParts !== undefined) appendAgentInput(conversation, request.inputParts);
        appendRequestRows(
          conversation,
          request.appendMessagesForRun?.(runId) ?? request.appendMessages,
        );
      }
      // A run answers the row the conversation ends in: a user message, or a
      // tool result (the outcome of an approval) with nothing newer.
      assertConversationAnswerable(conversation);

      // AB-54 usage analytics: resolve agentName/principal deterministically now
      // (before `store.register`, so it's in place before any listRuns()/getRun()
      // call can observe this run) rather than relying on the tool-bubble-event
      // heuristic, which cannot see a run that never calls a tool.
      runAttribution.set(runId, chatRunAttribution(agentName, owner, sessionAgent));
      // COR-2009 — the audit log's "Started a run": who started it, the agent, and the chat it runs
      // in, which the log names by its title. Best effort and not awaited, so starting a run takes
      // no extra turn (AB-13 above); the trail tracks the write until it is disposed.
      void core.auditTrailInstance?.record({
        runId,
        type: 'run.started',
        principal: owner,
        detail: { agentName, sessionId },
      });
      const runRuntime = await runtime.createRunRuntime(
        {
          ...request,
          agentName,
          sessionId,
          runId,
          requestContext,
        },
        {
          sessionAgent,
          memoryOwner: owner,
          withoutMemory: triedRun,
          sessionMetadata: session?.metadata,
        },
      );
      runRequestContexts.set(runId, requestContext);

      const disposeStreamListeners: Array<() => void> = [];

      // COR-1524 — a file agent's definition is stored, and this run tied to it, before the
      // session names the run, so recovery always finds the snapshot the session's hash points at.
      if (sessionAgent?.agentBinding !== undefined) {
        await core.fileAgents?.recordBoundRun(sessionAgent.agentBinding, runId);
        heldAgentReference = core.fileAgents !== undefined;
      }
      // COR-3422 — who shaped this run, recorded before anything of it can act: who started it,
      // and the editors of the definition it was resolved from. It is recorded before the session
      // names the run, so no storage is awaited between the run's promotion and its start.
      await recordRunContributors(runId, sessionId, agentName, sessionAgent, takenUp);
      const chatJoin = await joinChatBeforeSave(runId, sessionId, session);
      const sessionMetadata = () => ({
        lastRunId: runId,
        ordinaryRunId: ordinaryRunProvenance(taskOrigin, agentName, runId),
        ...reservedMetadata(request.reservation, runId),
        lastRunStatus: 'running',
        // This run's own starting entry: durable steering counts it as
        // starting, until its `promoted` entry is logged and for a bounded
        // time, even when another run's save replaces `lastRunId`.
        ...(peers.durableSteeringStore() === undefined
          ? {}
          : { steeringStartingRuns: { [runId]: runtimeServices.clock.nowISO() } }),
        lastUserMessage: requestText,
        // COR-1577 — the definition the named agent had when this run started, so recovery can
        // tell when the catalog's has moved on. Null for the default agent, which has none.
        [SESSION_AGENT_REVISION_METADATA_KEY]: sessionAgent?.definitionRevision ?? null,
        // COR-1524 — the file the agent was read from, by hash, so recovery builds from the
        // snapshot. Null for a code-defined agent, and for the default one.
        [SESSION_AGENT_DEFINITION_HASH_METADATA_KEY]: sessionAgent?.agentBinding?.hash ?? null,
        // COR-2230 — what a code agent was when this run started, which recovery compares with
        // the agent it finds: the plugin version (a built-in agent has none) and the overrides
        // in force. Null for a file agent and the default agent.
        ...sessionPinMetadata(sessionAgent?.agentPin, runId),
        // Reset the active-skill snapshot at the start of every run so a reused
        // session never seeds a fresh run with the PREVIOUS run's active skills.
        // The snapshot is otherwise written only by createSkillRecordSnapshotHook
        // after the run's first onStep boundary; if the durable process crashes
        // before that first snapshot, recovery would read this session's stale
        // records and pre-seed the new run with skills a live fresh run would not
        // have. null clears it: buildRunDepsFromSession runs the value through
        // isSkillActivationRecordArray, which rejects null → the recovered run
        // starts empty, exactly as a fresh run would (PRRT_kwDORvupsc6Mddv3).
        //
        // All three keys, not just the records. The run id and step are what
        // readCommittedScheduledSkillSnapshot matches on, and a stale pair left
        // behind would let it accept a committed step snapshot belonging to a
        // previous run on this session.
        activeSkillRecords: null,
        activeSkillRecordsRunId: null,
        activeSkillRecordsStep: null,
        // Durable recovery needs the authority that was safe to persist at
        // dispatch time. Credentials, tracing, and other request-local data
        // intentionally never cross the session boundary.
        lastRequestAuthority: persistedRequestAuthority(requestContext, agentName),
        lastRequestAuthorities: { [runId]: persistedRequestAuthority(requestContext, agentName) },
        // AB-359, COR-718 — persist the run's OWNER (`request.principal`, or
        // `anonymous:local` when it states none), never
        // `requestContext.authority.principalId`: that is tool-execution
        // authority, and it is synthesized as `run:${runId}` when the caller
        // omitted a principal, per `normalizeRunRequestContext` above. Persisting
        // it lets a recovered run's real owner authorize against durable
        // `eventHistory` after a process restart, when `runAttribution` (AB-54's
        // in-memory-only map) has been lost. Written unconditionally, like
        // `runAttribution.set` above: every run has an owner, so a restart
        // reads the same owner the run had live.
        lastRunOwningPrincipals: { [runId]: owner },
        // COR-718 — the session's owner, written once: `mergeMetadata` keeps the
        // stored owner when the session already has one.
        [SESSION_OWNER_METADATA_KEY]: owner,
        // COR-1911 — the session of an agent being tried says so once, when it is created.
        ...peers.triedOriginMetadata(triedRun, session),
      });
      const savedAsRunning = await peers.saveSession(
        sessionId,
        conversation,
        sessionMetadata(),
        // Stamp a new session with the dispatched agent (PRRT_kwDORvupsc6MbUsN) so it
        // is not always recorded as the house default 'bureau'. An existing session keeps the
        // agent it was created for.
        agentName,
        baseConversationHistory,
        undefined,
        undefined,
        // COR-2285 — this save starts the run, so it refuses a context archived meanwhile.
        true,
        // COR-2437 — a continuation's own judgment, decided inside the same atomic update.
        (current) => {
          const guarded = request.startGuard?.(current, runId) ?? undefined;
          chatJoin.duringSave(current);
          if (request.reservation === undefined || current === undefined) return guarded;
          const fence = current.metadata['reservedStartFence'];
          if (
            current.metadata['lastRunId'] !== runId ||
            (typeof fence === 'number' && fence > request.reservation.fence)
          )
            throw new BureauError('Reserved session was superseded', 'CONFLICT');
          return guarded;
        },
      );
      // The run starts from the rows this save wrote, its opening message among them.
      baseConversationHistory = conversation.current;
      await chatJoin.afterSave(savedAsRunning);
      if (request.reservation !== undefined) await ledgerClaim?.assertCurrent();
      notifySessionSaved(request, runId, savedAsRunning);

      // F3 — opt-in `requestHumanInput` wiring for a REAL durable run
      // (`options.humanInput`). This closes the tracked wiring gap: the tool's
      // mutable `pendingHumanWait` slot must be the EXACT object Weft hands
      // back as `ctx.services` (durable's own per-run deps), and its
      // `HumanWaitParkedEvent` dispatch must land on the EXACT emitter this
      // run's `ActiveRun` exposes — neither exists until `createActiveRun`
      // constructs them below, and both are internal to the durable adapter.
      // `emitter` is threaded in directly (built here, handed to
      // `createActiveRun` to use instead of minting its own); the
      // `ctx.services` reference is captured via `onServices`, a synchronous
      // hook the durable adapter fires immediately before `engine.prepare` —
      // see `DurableActiveRunOptions.onServices` in operative for why this is
      // the only point such a reference can be obtained. Once captured, the
      // tool's `pendingHumanWait` setter forwards onto it, so a real
      // `requestHumanInput` call actually parks the workflow AND fires an
      // observable event — reaching the `activeRun.addEventListener(
      // HumanWaitParkedEvent.type, …)` listener below (AB-13 `markParked`)
      // and `store`'s action log (AB-20 `listPendingReviews`).
      let humanInputEmitter: CompletableEventTarget<CombinedOperativeEventMap> | undefined;
      // Shared `ctx.services` capture for BOTH durable-only opt-in tools this
      // run may wire (`requestHumanInput` and `scheduleWakeup`): Weft's
      // durable adapter fires exactly one `onServices` hook per run
      // (`DurableActiveRunOptions.onServices`, immediately before
      // `engine.prepare`), so a SINGLE ref/hook is captured here and handed to
      // whichever context(s) `wireDurableOptInTools` wires below need it —
      // two separate hooks would have the later one clobber the earlier
      // one's `onServices` property in the `createActiveRun` options object
      // literal, silently breaking whichever tool composed first.
      const servicesRef: { current?: DurableRunDeps } = {};
      // COR-1710 — the tools this task is granted, read from the settings once and recorded on its
      // admission record below, so its recovery offers the same ones.
      // COR-1911 — a tried agent is granted neither `scheduleWakeup` nor `decide`, whatever the
      // settings offer, and the admission record below keeps that grant for its recovery.
      const toolGrant = peers.toolGrantFor(triedRun, sessionAgent);
      const wantsHumanInput = toolGrant.humanInput !== false && !!runtime.durable;
      const wantsWakeup = toolGrant.wakeup && !!runtime.durable;
      // COR-1709: offered to exactly the runs that are offered `requestHumanInput`.
      const decideWiring = lateDecisions.toolWiringFor(!!runtime.durable, owner, toolGrant.decide);
      if (wantsHumanInput) {
        humanInputEmitter = new CompletableEventTarget<CombinedOperativeEventMap>();
      }
      // AB-336: `wireDurableOptInTools` is the ONE place this wiring lives —
      // shared with `buildRunDepsFromSession`'s recovery path
      // (`runtime-composition.ts`), which used to omit it entirely.
      const runToolbox: BureauToolbox = wireDurableOptInTools(runRuntime.toolbox, servicesRef, {
        humanInput: wantsHumanInput,
        inputSchemas: humanInputSchemasOf(toolGrant.humanInput),
        wakeup: wantsWakeup,
        runId,
        decide: decideWiring,
        ...(humanInputEmitter ? { humanInputEmitter } : {}),
      });
      const durableServicesOnServices = runtime.durable
        ? (services: DurableRunDeps) => {
            servicesRef.current = services;
            configureChildWaitServices(services, owner);
          }
        : undefined;

      // AB-67/AB-199 — steering is scoped to in-memory (process-local)
      // sessions only: a durably-configured bureau's `submitSteeringCommand`
      // always rejects pause/resume as `unsupported-capability`, so a
      // durable run never needs a gate. An in-memory run's gate is created
      // (or reused) HERE, eagerly, before `createActiveRun` — not lazily
      // inside `submitSteeringCommand` — because a pause admitted mid-run
      // must gate THIS run's own `runStep` boundary; a gate created only on
      // first use would miss every run already started before the first
      // `submitSteeringCommand` call for its session. A gate with no
      // `pause`/`resume` ever admitted against it is inert: `getDesiredState()`
      // stays `{ paused: false, configVersion: 0 }`, which `run-step.ts`'s
      // `maybeDispatchSteeringApplied` never fires for (`configVersion > 0`
      // guard) — identical to today's no-`steering`-dependency behavior.
      // `promoteForNewRun()` promotes any agent-identity bump a prior run
      // deferred (AB-199's coordinator amendments, 2026-09-02 addendum); a
      // no-op when nothing was pending.
      // AB-200: durable runs get a steering gate too. They were excluded
      // while `submitSteeringCommand` refused every durable command —
      // attaching a gate nothing could ever write to was pointless. Now
      // that durable steering persists and recovers, excluding them would
      // be the actual bug: a command admitted and durably recovered would
      // never reach the run it was meant to steer.
      // A durable run must see the session's logged desired state at its
      // own step 0, so its start is itself a logged event: catching up and
      // appending `promoted` folds everything other processes (or this one,
      // before a restart) admitted, and records the promotion in log order.
      const steeringKv = peers.durableSteeringStore();
      const steeringSession =
        steeringKv === undefined ? undefined : await runtime.sessionStore?.load(sessionId);
      if (savedAsRunning) runSessionIncarnations.set(runId, savedAsRunning.incarnation);
      if (
        steeringKv !== undefined &&
        (steeringSession === undefined ||
          steeringSession.incarnation !== savedAsRunning?.incarnation)
      ) {
        // Saved just above; gone now, or replaced by a recreated session,
        // only if deleted concurrently. A durable run must not start on a
        // gate the steering log does not feed, nor steer, log into, or later
        // save over a session it was never started in.
        await rejectDeletingSession(sessionId, owner);
        throw new BureauError(
          `Session "${sessionId}" was deleted while run "${runId}" was starting.`,
          'CONFLICT',
        );
      }
      // The session was already saved as running this run. If the run then
      // never starts, it is recorded as failed rather than left a phantom —
      // decided inside the session's own update, so it applies only while
      // this very run is still the session's latest: not to a session
      // deleted meanwhile (saving would recreate it), nor over a newer run
      // another process started.
      const markStartFailed = async (error: unknown): Promise<void> => {
        if (steeringSession === undefined) return;
        try {
          await runtime.sessionStore?.update(sessionId, (current) => {
            if (current?.incarnation !== steeringSession.incarnation) return undefined;
            if (
              request.reservation !== undefined &&
              current.metadata['reservedStartFence'] !== request.reservation.fence
            )
              return undefined;
            // Never starting now, whichever run is the session's latest.
            const starting = current.metadata['steeringStartingRuns'];
            const stillStarting =
              typeof starting === 'object' && starting !== null && !Array.isArray(starting)
                ? Object.fromEntries(
                    Object.entries(starting).filter(([startingRunId]) => startingRunId !== runId),
                  )
                : starting;
            return {
              ...current,
              metadata: {
                ...current.metadata,
                ...(stillStarting === undefined ? {} : { steeringStartingRuns: stillStarting }),
                ...(current.metadata['lastRunId'] === runId
                  ? { lastRunStatus: 'error', lastError: serializeUnknownError(error) }
                  : {}),
              },
            };
          });
        } catch (rollbackError) {
          diagnose({
            level: 'error',
            scope: 'steering',
            message: `[bureau] Could not mark session "${sessionId}" failed after run "${runId}" failed to start: ${serializeUnknownError(rollbackError)}`,
          });
        }
      };
      if (steeringKv !== undefined && steeringSession !== undefined) {
        try {
          await peers.enqueueSteering(sessionId, () =>
            peers.appendThenApplySteering(
              steeringKv,
              sessionId,
              steeringSession.incarnation,
              {
                type: 'promoted',
                runId,
                now: runtimeServices.clock.nowISO(),
              },
              request.reservation !== undefined,
            ),
          );
        } catch (error) {
          await markStartFailed(error);
          throw error;
        }
        steeringRunIncarnations.set(runId, steeringSession.incarnation);
        peers.pollSessionSteering(sessionId, steeringSession.incarnation, runId);
      } else {
        const promotedGate = peers.getSessionSteeringGate(sessionId);
        promotedGate.promoteForNewRun(runId, runtimeServices.clock.nowISO());
        // COR-2097: a pending identity whose deadline passed before this run could take it.
        announceSteeringTransitions(promotedGate, (announced) => emitter.dispatch(announced));
      }
      const steeringGate = peers.getSessionSteeringGate(sessionId);
      // AB-67/AB-199 — a per-run VIEW of the shared session gate (see
      // `steering.ts`'s `forRun` doc comment): a pause bound to a DIFFERENT
      // concurrent run on this same session must never block this one.
      const runSteeringGate = steeringGate.forRun(runId);

      // COR-690: the last admission check before the run and its toolbox are
      // registered. Everything from that check to the registration is
      // synchronous, so a `shutdown()` that started during the awaits above
      // rejects this run instead of letting it start outside shutdown's snapshot.
      let activeRun: ReturnType<typeof createActiveRun>;
      let startedRunOptions: RunOptions;
      // A continuation can lose its durable admission race after `prepare()` has written its
      // shell. Its driver still emits a terminal result so local teardown runs, but that result
      // must not put the rejected continuation marker back into a session another Bureau already
      // restored. This is deliberately scoped to the `beforeLaunch` rejection: ordinary terminal
      // errors retain their usual conversation save.
      let admissionRejectedBeforeLaunch = false;
      const authorizeTaskAdmission =
        request.reservation === undefined
          ? request.authorizeTaskAdmission
          : async (admittedRunId: string, kind: 'durable' | 'local') => {
              await ledgerClaim?.assertCurrent();
              await request.authorizeTaskAdmission?.(admittedRunId, kind);
            };
      const confirmTaskAdmission = request.confirmTaskAdmission;
      const rejectTaskAdmission = request.rejectTaskAdmission;
      let preserveRejectedContinuation = false;
      let localAdmissionAuthorized = false;
      // COR-3134 — an external run has no durable workflow, so on a durable Bureau too its task is
      // admitted as `local`: a start that claims the receipt only once the run is created.
      const localTaskAdmission = (() => {
        if (drivenByDurableEngine) return undefined;
        return authorizeTaskAdmission;
      })();
      const preserveRejectedLocalContinuation = async (): Promise<void> => {
        if (!localAdmissionAuthorized) return;
        preserveRejectedContinuation = (await rejectTaskAdmission?.(runId)) === false;
      };
      // COR-1707 — with no session store, nothing saves the context's rows or claims what they
      // reference, so the task holds its own rows, its input included, under its run for the
      // task's life, as a catalog run does; its end releases them (the terminal listeners below).
      const rowHolder: 'session' | 'run' = runtime.sessionStore === undefined ? 'run' : 'session';
      try {
        // COR-1481 — the task's record, before anything of the run starts, so a
        // record that cannot be written ends the start like any other start failure.
        const taskAdmission = () => ({
          taskId: runId,
          contextId: sessionId,
          incarnation: runSessionIncarnations.get(runId) ?? savedAsRunning?.incarnation ?? '',
          agentName,
          owner,
          ...startedByField(request.startedBy),
          a2aTask: request.a2aTask?.(runId),
          origin: taskOrigin,
          // The text the run began with, whether it came as `message` or as an appended user row.
          message: request.message ?? (requestText === '' ? undefined : requestText),
          tools: toolGrant,
          // COR-3134 — recorded with the task, so a later read never asks the catalog.
          ...(externalRunner === undefined ? {} : { external: true as const }),
          admissionFence: request.taskAdmissionFence?.(runId),
          ...(request.reservation === undefined
            ? {}
            : { reservationFence: request.reservation.fence }),
        });
        await core.tasks.recordAdmission(taskAdmission());
        await request.assertTaskAdmissionLive?.(runId);
        // COR-1476 — inside the block below, so a gate that cannot be built
        // (its session read fails) ends the promoted run like any other start
        // failure: its end is logged and its session's input settled.
        const runSessionInputGate = peers.sessionInputGateFor(
          sessionId,
          runId,
          runSessionIncarnations.get(runId) ?? savedAsRunning?.incarnation,
        );
        // COR-1481 — the fence again, now that the session is saved and before the run
        // registers: a deletion that began during the awaits above has already looked
        // for this session's runs and would not find this one.
        assertRunCreationStillOpen(sessionId);
        const buildStartedRunOptions = (): RunOptions => ({
          generate: runRuntime.generate,
          toolbox: runToolbox,
          conversation,
          // COR-2106 — children this run dispatches carry Bureau's tier.
          ...bureauInvariantsField(runtime.bureauChildInvariants),
          // COR-1577 — the named agent's own options (stop conditions, structured output and
          // its retries, …), before the ones Bureau sets below, which win.
          ...copyAgentOwnedRunOptions(sessionAgent?.options),
          ...(chatCostBudget === undefined ? {} : { costBudget: chatCostBudget }),
          // COR-716 — a managed asset in this run's input (or in input admitted to
          // its session mid-run) resolves as the run's owner.
          ...sessionRunMediaOptions(sessionAgent, runtime.mediaOptionsFor(owner, rowHolder)),
          maximumSteps: effectiveMaximumSteps,
          maximumTokens: effectiveMaximumTokens,
          // COR-1577 — a named agent's stop conditions replace the Bureau's default ones.
          stopWhen: sessionAgent?.options.stopWhen,
          // AB-260: the bureau's single composed RuntimeServices instance,
          // snapshotted into every run it starts.
          // COR-2387 — a detector failure on this run's tool results taints its session.
          onToolResultTaint: runRuntime.onToolResultTaint,
          runtime: runtimeServices,
          displayClock,
          ...(runSteeringGate ? { steering: runSteeringGate } : {}),
          // COR-1269 — stamped onto this run's hook-plan observations.
          sessionId,
          // COR-1476 — input admitted while this run is live, delivered at
          // each of its step boundaries.
          ...(runSessionInputGate ? { sessionInput: runSessionInputGate } : {}),
          // COR-1265 criterion 8 — merged AFTER the trailing registration, so
          // the Bureau tier is complete before it becomes the merge's `bureau`
          // tier. The merge copies every entry into a fresh
          // registry, which is what makes the plan a snapshot: a registration
          // added to `runRuntime.hooks` afterwards cannot reach this run.
          hooks: runtime.composeRunHooks({
            bureau: registerTrailingOnStep(
              runRuntime.hooks,
              'bureau:pending-approval-persist',
              createPendingApprovalPersistHook(
                runId,
                sessionId,
                pendingApprovalOverrides,
                peers.persistPendingApprovalOverrideWithRetry,
              ),
            ),
            // COR-1577 — a named agent's own hook tier follows the Bureau's, as on a catalog dispatch.
            agent: sessionAgent?.options.hooks,
          }),
          executeOptions: sessionExecuteOptions(sessionAgent?.options, requestContext),
          // Thread agentName and runId so curated tool.* bubble events are stamped
          // with {agentName, runId, step} metadata (C3) and durable launch input
          // carries the owning agent for audit/recovery attribution (F2). Fall back
          // to BUREAU_AGENT_NAME when the request omits it, matching the agent the
          // session is stamped with — otherwise the durable input + tool events
          // carry an empty agentName while the session says 'bureau'.
          agentName,
          runId,
          // The start's trace context parents this run's spans, as a catalog dispatch's does.
          ...(request.traceContext === undefined ? {} : { parentContext: request.traceContext }),
          ...(request.withTraceContext === undefined
            ? {}
            : { withTraceContext: request.withTraceContext }),
        });
        startedRunOptions = buildStartedRunOptions();
        // Durable runs claim this receipt in their post-prepare `beforeLaunch` fence. An in-memory
        // run has no such boundary, so it claims only after all synchronous preparation succeeded,
        // immediately before irreversible local creation. Keep the optional call outside the
        // ordinary path: `await undefined` adds a microtask to every normal in-memory start.
        if (localTaskAdmission !== undefined) {
          await localTaskAdmission(runId, 'local');
          localAdmissionAuthorized = true;
          // Authorization is durable and asynchronous. Re-establish COR-690/COR-1481's
          // synchronous fence immediately before local creation, so a shutdown or deletion that
          // started while the receipt was claimed cannot miss this run.
          assertRunCreationStillOpen(sessionId);
        }
        // COR-3134 — the turn of an external agent is the runner's, on the same run surface: it
        // is never a workflow. A runner that records a checkpoint may reattach to the same
        // external turn. The lease sweep settles other abandoned turns without resending them.
        activeRun =
          externalRunner !== undefined
            ? createExternalRun(externalRunner, {
                runId,
                sessionId,
                agentName,
                message: request.message,
                fallbackMessage: requestText,
                conversation,
                state: runnerState,
                onState: (state) => {
                  lastRunnerState = state;
                },
                runSessionInputGate,
                owner,
              })
            : createActiveRun(
                startedRunOptions,
                // Route through the durable engine when one was composed (durable
                // + storage). The conversation already carries the seeded user/system
                // messages, so no separate `prompt` is passed — the workflow snapshots it.
                // The run is then checkpointed and resumes from its last step after a crash.
                runtime.durable
                  ? {
                      engine: engineForStartedRuns(
                        runtime.durable.engine,
                        () => core.runAdmissionClosed,
                      ),
                      checkpointStore: runtime.durable.checkpointStore,
                      // COR-625: this run's terminal checkpoint-retention step,
                      // folded into its `closed()`. Memoized per run id, so the
                      // listeners below firing it independently costs nothing.
                      ...(peers.durableTerminalCleanup()
                        ? { terminalCleanup: peers.runTerminalCheckpointCleanup }
                        : {}),
                      runId,
                      // Carry the owning session in the durable input so boot recovery can
                      // correlate a recovered handle back to its session without a side
                      // table (see recoverDurableRuns / resolveRunServices).
                      sessionId,
                      // Lets durable steering in any process find this run as live
                      // for this session incarnation (`liveSessionRunIdsEverywhere`).
                      ...reservedDurableFlags(request.reservation),
                      tags: [
                        taskOriginTag(taskOrigin),
                        ...reservedDurableFlags(request.reservation).tags,
                        ...(steeringSession === undefined
                          ? []
                          : [steeringSessionRunTag(sessionId, steeringSession.incarnation)]),
                      ],
                      launchObserver: observeLaunch(request, runId, sessionId),
                      ...(humanInputEmitter ? { emitter: humanInputEmitter } : {}),
                      ...(durableServicesOnServices
                        ? { onServices: durableServicesOnServices }
                        : {}),
                      ...(authorizeTaskAdmission === undefined
                        ? {}
                        : {
                            beforeLaunch: async () => {
                              try {
                                await authorizeTaskAdmission(runId, 'durable');
                              } catch (error) {
                                admissionRejectedBeforeLaunch = true;
                                throw error;
                              }
                            },
                          }),
                    }
                  : undefined,
                // AB-214 review (PRRT_kwDORvupsc6esZTF): thread the authenticated
                // principal starting this run into `LivenessSnapshot.owner` — AC4
                // reserves an absent owner for a standalone (non-Bureau) run, and a
                // Bureau-started run always has one to give.
                { owner, semanticEvents: chatSemanticEventsFor(taskOrigin, sessionId) },
              );
      } catch (error) {
        peers.launches.over(runId);
        await preserveRejectedLocalContinuation();
        if (!preserveRejectedContinuation)
          await core.tasks.discard(runId, request.reservation?.fence).catch(() => undefined);
        // Promoted but never started, so no terminal listener will ever log
        // its end: log it here, or every process would count this run as
        // starting and keep a pause bound to it accepted.
        const endEvent = {
          type: 'run-ended',
          runId,
          now: runtimeServices.clock.nowISO(),
        } as const;
        // COR-1476 — a run that never starts has ended: it releases its gate
        // and, with no other run on the session, cancels the input left open.
        // Tracked rather than awaited, as a terminal listener's settlement is,
        // so a write that must be retried never holds this caller's rejection.
        const settleFailedStart = async () => {
          if (
            request.reservation !== undefined &&
            ledgerClaim !== undefined &&
            steeringKv &&
            steeringSession
          ) {
            try {
              const ended = await peers.enqueueSteering(sessionId, async () => {
                let condition = await ledgerClaim.currentCondition();
                while (condition) {
                  try {
                    await peers.appendThenApplySteering(
                      steeringKv,
                      sessionId,
                      steeringSession.incarnation,
                      endEvent,
                      false,
                      condition,
                    );
                    return true;
                  } catch (appendError) {
                    if (!(appendError instanceof ReservedRunSteeringFenceLostError))
                      throw appendError;
                    const next = await ledgerClaim.currentCondition();
                    if (!next || next.expectedValue === condition.expectedValue) return false;
                    condition = next;
                  }
                }
                return false;
              });
              if (!ended) return;
              peers.logRunBoundarySteering(sessionId, steeringGate, endEvent);
              peers.trackSessionInputSettlement(
                peers.settleSessionInputsAfterRunEnd(sessionId, runId),
              );
            } catch (fenceError) {
              if (!(fenceError instanceof ReservedRunSteeringFenceLostError)) throw fenceError;
            }
          } else {
            peers.logRunBoundarySteering(sessionId, steeringGate, endEvent);
            peers.trackSessionInputSettlement(
              peers.settleSessionInputsAfterRunEnd(sessionId, runId),
            );
          }
        };
        await settleFailedStart();
        await markStartFailed(error);
        throw error;
      }
      activeRuns.add(activeRun);
      request.onActiveRun?.(activeRun);
      runToolboxes.add(runToolbox);
      runToolboxesByRunId.set(runId, runToolbox);
      // COR-2106 — what the run gives its tool calls, kept for the approved call that resumes later.
      const startedScope = runScopedExecutionContextOf(startedRunOptions);
      if (startedScope !== undefined) runScopedContexts.set(runId, startedScope);
      if (startedRunOptions.hooks !== undefined) runHookPlans.set(runId, startedRunOptions.hooks);
      // AB-96 — the versioned run-lifecycle frame stream. Registered before
      // `store.register` so `run-started` is the first frame a live subscriber
      // ever sees for this run.
      const disposeRunFrameForwarder = createRunFrameForwarder(
        runId,
        activeRun,
        (frame) => peers.emitLiveFrame({ type: 'run-envelope', runId, frame }),
        // AB-260: the bureau's single composed RuntimeServices clock, so
        // every run-lifecycle frame this forwarder emits is origin-derived
        // for a manually-clocked bureau rather than reading the real clock.
        { clock: runtimeServices.clock.now },
      );
      disposeStreamListeners.push(disposeRunFrameForwarder);
      // Registered here, for the same reason the frame forwarder is: before
      // `store.register`, which is what drives `run.registered` onto this
      // bureau's own feed. A client that reacts to `run.registered` by
      // subscribing to `operative.runs.events` would otherwise race an entry
      // that does not exist yet.
      disposeStreamListeners.push(
        attachRunEventFeed(runId, activeRun, runEventFeeds, {
          now: runtimeServices.clock.now,
          outcomeDetails: runOutcomeDetails,
          onError: (error, kind) => {
            diagnose({
              level: 'error',
              scope: 'event-feed',
              message: `[bureau] run event feed threw recording a "${kind}" event for run ${runId}:`,
              cause: error,
            });
          },
        }),
      );
      peers.emitLiveFrame({
        type: 'run-envelope',
        runId,
        frame: createRunStartedFrame({ runId, sessionId, agentName }, runtimeServices.clock.now),
      });

      // AB-13 — free this run's concurrency slot while it is parked on a
      // human-wait signal; `HumanWaitParkedEvent` fires on the SAME emitter
      // `store.register` subscribes to below, so this observes both the
      // in-memory and durable paths identically.
      const flowController = core.flowController;
      if (flowController) {
        activeRun.addEventListener(HumanWaitParkedEvent.type, () => {
          flowController.markParked(runId);
        });
      }

      // AB-67/AB-199 — the write side of cross-run steering dedupe:
      // `SteeringGate.getAppliedFloor()` (the read side `run-step.ts`
      // consults) only reflects reality once something raises it.
      // `runStep` dispatches `SteeringAppliedEvent` on this exact run's
      // emitter the moment it observes a `configVersion` at its boundary
      // (`run-step.ts`'s `maybeDispatchSteeringApplied`), so listening here
      // is the one place that fires for both drivers identically.
      activeRun.addEventListener(SteeringAppliedEvent.type, (event) => {
        peers.logRunBoundarySteering(sessionId, steeringGate, {
          type: 'applied',
          runId: event.effective.appliedAtRunId,
          configVersion: event.effective.configVersion,
          now: event.effective.appliedAt,
        });
      });

      /** A task that held its own rows (no session store) lets them go when it ends. */
      const releaseTaskRowClaims = (ended: ReleasableConversation): void => {
        if (rowHolder !== 'run') return;
        void peers.trackCatalogAssetRelease(
          core.catalogRunAssets.releaseConversation({
            runId,
            principalId: ownerOrLocal(owner),
            conversation: ended,
          }),
        );
      };
      // The session will record this run's end once it is terminal; a reader that asks before that
      // (`whenRunRecorded`) waits for the save, whenever the run gets there.
      peers.expectTerminalSessionRecord(runId);
      activeRun.once('run.completed', (event) => {
        activeRuns.delete(activeRun);
        erroredActiveRuns.delete(activeRun);
        releaseTaskRowClaims(event.conversation);
        core.releaseRunToolboxWhenIdle(runToolbox);
        peers.disposeRegisteredStreamListeners(disposeStreamListeners);
        // COR-625: a terminal transition owes this run one checkpoint-
        // retention step whether or not anyone ever calls `closed()`.
        // Memoized per run id, so this and `closed()`'s own fold resolve the
        // SAME step. Fire-and-forget: the step records its own
        // acknowledgement durably and never rejects.
        void peers.runTerminalCheckpointCleanup(runId);
        // AB-67's ratified Abort row: a session's pause/resume never carries
        // into a future run. Any command still `accepted` and bound to this
        // run transitions to `failed`/`'run-terminal'` the moment the run
        // reaches ANY terminal state — completed here, aborted in the
        // sibling listener below.
        peers.logRunBoundarySteering(sessionId, steeringGate, {
          type: 'run-ended',
          runId,
          now: runtimeServices.clock.nowISO(),
        });
        core.flowController?.settle(runId);
        queueMicrotask(() => peers.releaseTerminalRunReviewState(runId));

        const finishReason = event.finishReason;
        const lastRunStatus = isFailureFinishReason(finishReason) ? 'error' : 'completed';

        const report = buildTerminalReportFromCompletedEvent(runId, event);
        peers.emitLiveFrame({
          type: 'run-envelope',
          runId,
          frame: createRunFinishedFrame({ runId, report }, runtimeServices.clock.now),
        });

        if (!admissionRejectedBeforeLaunch) {
          peers.persistTerminalSession(
            () =>
              peers.saveRunTerminalSession(
                runId,
                sessionId,
                event.conversation,
                {
                  lastRunId: runId,
                  lastRunStatus,
                  lastFinishReason: event.finishReason,
                  ...(isFailureFinishReason(event.finishReason)
                    ? { lastError: serializeUnknownError(event.error) }
                    : {}),
                  // COR-3134 — the runner's resume state, as its turn left it.
                  ...runnerStateMetadata(externalRunner, lastRunnerState),
                },
                agentName,
                baseConversationHistory,
              ),
            {
              runId,
              sessionId,
              status: lastRunStatus,
              spend: { agentName, owner, costEstimate: event.costEstimate },
            },
          );
        }
      });

      activeRun.once('run.aborted', (event) => {
        activeRuns.delete(activeRun);
        erroredActiveRuns.delete(activeRun);
        releaseTaskRowClaims(event.conversation);
        core.releaseRunToolboxWhenIdle(runToolbox);
        peers.disposeRegisteredStreamListeners(disposeStreamListeners);
        // COR-625: a terminal transition owes this run one checkpoint-
        // retention step whether or not anyone ever calls `closed()`.
        // Memoized per run id, so this and `closed()`'s own fold resolve the
        // SAME step. Fire-and-forget: the step records its own
        // acknowledgement durably and never rejects.
        void peers.runTerminalCheckpointCleanup(runId);
        core.flowController?.settle(runId);
        queueMicrotask(() => peers.releaseTerminalRunReviewState(runId));
        // See the identical call in the `run.completed` listener above.
        peers.logRunBoundarySteering(sessionId, steeringGate, {
          type: 'run-ended',
          runId,
          now: runtimeServices.clock.nowISO(),
        });

        const report = buildTerminalReportFromAbortedEvent(runId, {
          usage: event.usage,
          costEstimate: event.costEstimate,
          reason: event.reason,
          error: event.error,
          steps: store.getRun(runId)?.steps ?? [],
          conversation: event.conversation,
        });
        peers.emitLiveFrame({
          type: 'run-envelope',
          runId,
          frame: createRunFinishedFrame({ runId, report }, runtimeServices.clock.now),
        });

        if (!admissionRejectedBeforeLaunch) {
          peers.persistTerminalSession(
            () =>
              // Persist the conversation carried on the abort event, NOT the
              // launch-time `conversation` closure. On the durable path the workflow
              // mutates per-step checkpoint snapshots, so a run that aborts after
              // checkpointed steps (e.g. when engine.cancel() wins the abort race)
              // reconstructs its abort RunResult from the checkpoint — the event's
              // conversation reflects those steps, whereas the closure still holds
              // only the seed transcript. For the in-memory loop the event carries
              // the same mutated instance, so this is correct on both paths.
              peers.saveRunTerminalSession(
                runId,
                sessionId,
                event.conversation,
                {
                  lastRunId: runId,
                  lastRunStatus: 'aborted',
                  // Write lastFinishReason too so an aborted session's metadata is
                  // internally consistent (status + finishReason agree) and a prior
                  // run's stale lastFinishReason on the same session can't linger. This
                  // is also what boot recovery now relies on: a recovered run that
                  // aborts settles through THIS listener (settleRecoveredRun is gone),
                  // so the field must be written here, not only on the old recovery path.
                  lastFinishReason: 'aborted',
                  lastError: serializeUnknownError(event.error),
                  // COR-2009 — why the run ended, when the run did not end itself: the host
                  // stopped it. Written on every abort, so an earlier run's reason never lingers.
                  lastRunEndReason: runsStoppedByShutdown.has(activeRun)
                    ? SESSION_END_REASON_HOST_STOPPED
                    : null,
                  // COR-3134 — the runner's resume state, as its turn left it.
                  ...runnerStateMetadata(externalRunner, lastRunnerState),
                },
                agentName,
                baseConversationHistory,
              ),
            {
              runId,
              sessionId,
              status: 'aborted',
              spend: { agentName, owner, costEstimate: event.costEstimate },
            },
          );
        }
      });

      activeRun.once('run.error', (_event) => {
        activeRuns.delete(activeRun);
        erroredActiveRuns.add(activeRun);
        core.releaseRunToolboxWhenIdle(runToolbox);
        // The stream listeners are deliberately NOT disposed here. `run.error`
        // is not terminal: Operative follows it with `run.completed`, which
        // carries the finish reason, so the `run.completed` listener above
        // disposes them once that event has reached them. Detaching on
        // `run.error` stopped the run frame forwarder and the run event feed
        // one event early, so a run that exceeded its budget never announced
        // it and a failed run's feed never recorded its terminal event
        // (COR-1419). A recovered run already works this way.
        // COR-625: a terminal transition owes this run one checkpoint-
        // retention step whether or not anyone ever calls `closed()`.
        // Memoized per run id, so this and `closed()`'s own fold resolve the
        // SAME step. Fire-and-forget: the step records its own
        // acknowledgement durably and never rejects.
        void peers.runTerminalCheckpointCleanup(runId);
        core.flowController?.settle(runId);
        queueMicrotask(() => peers.releaseTerminalRunReviewState(runId));
      });

      // A run can settle without any terminal event: a durable run whose engine lost a
      // checkpoint compare-and-swap, or was disposed, is abandoned to whoever owns it and
      // resolves its result quietly (`driveDurableRun`). The terminal listeners above never run
      // for it, and `run.error` no longer detaches the stream listeners, so a run that reported
      // an error before being abandoned would keep them attached for good. A result settles
      // only after any terminal event it carries has been dispatched, so detaching here cannot
      // cut off the `run.completed` the forwarder and the run event feed are waiting for. The
      // disposers drain as they run, which makes this a no-op after a terminal listener ran.
      detachBestEffortPromise(
        activeRun.result.finally(() => {
          erroredActiveRuns.delete(activeRun);
          peers.disposeRegisteredStreamListeners(disposeStreamListeners);
          // A result settles after any terminal event it carries has been dispatched, so a run
          // whose save has not started by now will not save: its end is not recorded here.
          peers.abandonTerminalSessionRecord(runId);
          // A quietly settled run can stay `running` in the store. Only an abandoned one is
          // handled: a terminal event already left `running` before the result settled.
          settleIfAbandoned(sessionId, runId, activeRun);
        }),
      );

      // COR-3134 — the run now owns its context's one turn. It gives it back once the turn's end
      // is recorded in the session, not when it settles: a next turn started in between would read
      // the runner's state from before this one left its own.
      keepExternalTurnUntilRecorded(externalRunner, externalTurn, activeRun, sessionId, runId);
      store.register(activeRun, runId);
      registeredForRecovery = true;
      runSessionIdentifiers.set(activeRun, sessionId);
      if (!drivenByDurableEngine && confirmTaskAdmission !== undefined) {
        try {
          await confirmTaskAdmission(runId);
        } catch (error) {
          diagnose({
            level: 'error',
            scope: 'continuation-admission',
            message: `[bureau] Could not confirm registered continuation "${runId}": ${serializeUnknownError(error)}`,
          });
        }
      }

      // AB-361/AB-34: the started-work control contract says an
      // acknowledged durable run is durable — a caller that holds this
      // run's identifier must be able to recover it after a crash at any
      // later point. `activeRun.durablyStarted` settles with the SAME write
      // `driveDurableRun`'s `context.engine.prepare(...)` performs on the
      // durable branch (`durable/active-run-driver.ts`), which commits before
      // the run's `onRunStart` hook runs, so this never waits on that hook
      // (COR-297). Awaited here,
      // AFTER `store.register` (so `run.started` is still the first frame
      // any live subscriber sees — an earlier await would let the deferred
      // `drive()` microtask run before this function's own subscription
      // exists) and immediately before returning, so this function's own
      // promise cannot resolve until the durable record is committed.
      // Guarded by `runtime.durable`, not an unconditional `await
      // activeRun.durablyStarted` — that field is `undefined` on the
      // in-memory branch (nothing durable to await), and an unconditional
      // `await undefined` would still cost every in-memory run one extra
      // microtask tick it does not have today.
      if (drivenByDurableEngine) {
        await activeRun.durablyStarted;
      }
      // Bound before the receipt write below: the run is executing by now, so an abort during a
      // slow write reaches it at once rather than once the write returns.
      if (request.signal !== undefined)
        peers.bindStartSignal(request.signal, runId, activeRun.result);

      created = serializeRunState(store.getRun(runId)!, sessionId);
    } catch (error) {
      // Reached either because the run never got as far as `store.register`
      // (no terminal event to settle through — the original reason this
      // catch exists), OR because `store.register` succeeded but the
      // AWAITED `durablyStarted` above rejected (a genuine durable-write
      // failure — `engine.prepare` rejecting, or a caller-supplied
      // `onServices` throwing; see `driveDurableRun`'s own review-fixed
      // handling of both, PRRT_kwDORvupsc6gWc39/PRRT_kwDORvupsc6gWb3a).
      // Either way this function is about to throw instead of returning a
      // run identifier to its caller, so release whatever this admission
      // claimed so it does not leak a phantom concurrency/singleton hold.
      // In the second case the run itself is already registered, but its
      // terminal `run.completed` listener already fired SYNCHRONOUSLY,
      // inside `makeErrorResult`'s `RunCompletedEvent` dispatch — by
      // construction this happens before this function's own `await
      // activeRun.durablyStarted` line can even resume (that rejection is
      // only observed in a later microtask) — never merely "will fire"
      // asynchronously afterward, so this cleanup is scoped to per-request
      // bookkeeping this function itself owns, not to unregistering the
      // run.
      core.flowController?.settle(runId);
      // COR-1524: a run that never registered has no terminal action to settle its snapshot
      // reference, so the reference is released here; a registered one settles through the store.
      if (heldAgentReference && !registeredForRecovery) {
        await core.fileAgents?.releaseRun(runId);
      }
      runRequestContexts.delete(runId);
      // AB-361 review (codex P2 PRRT_kwDORvupsc6ga0TX): only the
      // never-registered case may delete `runAttribution` — a run that
      // reached `store.register` is ALREADY a terminal FAILED run other
      // callers can observe via `listRuns()`/`getRun()` (its
      // `run.completed` listener fired synchronously, per the comment
      // above), and `resolveEventHistory()`'s authorization check fails
      // closed when this map entry is absent, locking the run's real owner
      // out of its own event history. A normal terminal run keeps its
      // attribution until an explicit `deleteRun`; this post-registration
      // durable-write-failure path must match that, not the
      // never-registered path's full cleanup.
      if (!registeredForRecovery) {
        runAttribution.delete(runId);
        await forgetRunContributors(runId, request.reservation);
      }
      // COR-424: no acknowledged run resulted, so the claim is released and a
      // retry starts afresh. That includes a run registered here whose
      // durable start then failed: the engine holds no record of it to
      // recover, so there is nothing for a retry to observe.
      const rejection = await startRefusal(error, sessionId, owner, request.agentName);
      await releaseRunCreationClaim(ledgerClaim, rejection);
      throw rejection;
    }
    // COR-424: the ledger records the run only once it is durably started,
    // so a retry never replays a run that a restart could not recover. When
    // recording fails, `complete` rejects with a
    // `RunCreationReceiptUnrecordedError` naming the run. The caller holds no
    // handle to that run, so it is aborted rather than left executing
    // unowned; the claim stays pending, and a retry observes the aborted run
    // and records its receipt.
    if (ledgerClaim === undefined) return created;
    return ledgerClaim.complete(created).catch((error: unknown) => {
      // A run whose launch fails too ends as that decides, and nobody has canceled it.
      peers.launches.whenLaunched(runId, () => {
        peers.abortTask(runId, 'Aborted: the task’s receipt was not recorded');
      });
      throw error;
    });
  }

  /**
   * COR-2285 — refuses a task in `session` when it is archived, with a `ContextArchivedError`,
   * releasing the run-creation claim first so an exact retry after an unarchive starts afresh.
   */
  async function refuseArchivedContext(
    session: AgentSession | undefined,
    sessionId: string,
    ledgerClaim: Parameters<typeof releaseRunCreationClaim>[0],
  ): Promise<void> {
    if (session === undefined || sessionArchivedAtOf(session.metadata) === null) return;
    const refusal = new ContextArchivedError(sessionId);
    await releaseRunCreationClaim(ledgerClaim, refusal);
    throw refusal;
  }

  /**
   * COR-3729 — refuses a task under the ID of a deleted context, releasing the run-creation claim.
   * A record of the deletion that can't be read from the store refuses it too.
   */
  async function refuseDeletedContext(
    sessionId: string,
    owner: string,
    ledgerClaim: Parameters<typeof releaseRunCreationClaim>[0],
  ): Promise<void> {
    try {
      await rejectDeletingSession(sessionId, owner);
    } catch (refusal) {
      await releaseRunCreationClaim(ledgerClaim, refusal);
      throw refusal;
    }
  }

  /**
   * COR-1577 — which agent a run is. A session is bound to the agent of the run that created it,
   * so an existing session decides, and a run that names another agent is refused; a new session
   * takes the named agent, or the default `bureau`. Starting a run and locating its
   * run-creation receipt both resolve the agent here, so the two cannot disagree on the ledger key.
   */
  function resolveRunAgentName(
    sessionId: string,
    session: AgentSession | undefined,
    statedAgentName: string | undefined,
  ): string {
    if (
      session !== undefined &&
      statedAgentName !== undefined &&
      statedAgentName !== session.agentName
    ) {
      throw new BureauError(
        `Session "${sessionId}" belongs to agent "${session.agentName}", so a run cannot name ` +
          `agent "${statedAgentName}".`,
        'BAD_REQUEST',
      );
    }
    return session?.agentName ?? statedAgentName ?? BUREAU_AGENT_NAME;
  }

  /**
   * COR-424 — the run-creation ledger, or `NOT_CONFIGURED` for a bureau whose
   * receipts could not survive a restart.
   */
  function requireRunCreationLedger(): NonNullable<typeof core.runCreationLedger> {
    if (core.runCreationLedger === undefined) {
      throw new BureauError(
        'Run-creation receipts need storage and a durable engine: "runCreationRequestId" ' +
          'is supported only by a bureau with durable execution.',
        'NOT_CONFIGURED',
        'durable',
      );
    }
    return core.runCreationLedger;
  }

  /**
   * COR-424 — where a run-creation request's receipt stands, keyed exactly as
   * `createRunFromRequest` keys the request. See `Bureau.locateRunCreationReceipt`.
   */
  async function locateRunCreationReceipt(
    request: LocateRunCreationReceiptRequest,
  ): Promise<RunCreationReceiptLocation> {
    const principal = typeof request.principal === 'string' ? request.principal : '';
    const requestId =
      typeof request.runCreationRequestId === 'string' ? request.runCreationRequestId.trim() : '';
    if (principal.trim().length === 0) toBadRequest('"principal" must be a non-empty string');
    if (requestId.length === 0) toBadRequest('"runCreationRequestId" must be a non-empty string');
    const ledger = requireRunCreationLedger();
    // A request that continued a session was keyed under the session's agent, so naming the
    // session resolves it the way starting the run did. A session that is not there, or is
    // another principal's, binds nothing, exactly as it would not have for the run.
    let agentName = request.agentName;
    const sessionId = request.sessionId?.trim();
    // COR-323 — no run belongs to an implicit default agent any more, so a query that names
    // neither the agent nor the session has no key to look under.
    if ((sessionId === undefined || sessionId.length === 0) && agentName === undefined) {
      toBadRequest('"agentName" or "sessionId" must say which agent the run was created as');
    }
    if (sessionId !== undefined && sessionId.length > 0) {
      const { session } = await peers.loadConversation(sessionId);
      const owner = ownerFromPrincipal(principal, toBadRequest);
      const visible =
        session !== undefined && isSessionAuthorityAuthorized(session.metadata, owner)
          ? session
          : undefined;
      agentName = resolveRunAgentName(sessionId, visible, request.agentName);
      // COR-323 — a session that is missing or not this principal's binds nothing, so the agent
      // must then be named.
      if (visible === undefined && request.agentName === undefined) {
        toBadRequest('"agentName" is required when "sessionId" names no session you can see');
      }
    }
    return ledger.locate({
      callerId: principal,
      agentName: agentName ?? BUREAU_AGENT_NAME,
      requestId,
    });
  }

  /**
   * COR-424 — release a run-creation claim whose request produced no run, so
   * a retry claims afresh. A failed release leaves the claim pending, and a
   * retry then reports the claimed run as not started rather than creating
   * one; the original failure is still what the caller sees.
   */
  async function releaseRunCreationClaim(
    claim: Extract<RunCreationAttempt, { kind: 'claimed' }> | undefined,
    cause: unknown,
  ): Promise<void> {
    if (claim === undefined) return;
    try {
      await claim.release(cause);
    } catch (releaseError) {
      diagnose({
        level: 'error',
        scope: 'run-creation-ledger',
        message: '[bureau] Failed to release a run-creation claim after the run was not created.',
        cause: releaseError,
      });
    }
  }

  /**
   * COR-3730 — a start that could not reach its store, at whichever step, says that. A run whose
   * receipt could not be recorded had started, and its own error says so.
   */
  async function startRun(
    request: CreateRunRequest & SessionTaskFields,
  ): Promise<CreatedRunSummary> {
    try {
      return await createRunFromRequest(request);
    } catch (error) {
      if (
        error instanceof BureauError ||
        error instanceof RunCreationReceiptUnrecordedError ||
        !isStoreUnavailable(error)
      ) {
        throw error;
      }
      throw new RunStartStoreUnavailableError(error);
    }
  }

  return { createRunFromRequest: startRun, locateRunCreationReceipt, recoverExternalRun };
}
