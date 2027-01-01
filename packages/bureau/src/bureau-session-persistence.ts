import type {
  AgentSession,
  JSONValue,
  RuntimeClock,
  RuntimeServices,
  SessionStore,
  Store,
} from '@lostgradient/operative';
import {
  createAgentSession,
  SESSION_OWNER_METADATA_KEY,
  sessionArchivedAtOf,
} from '@lostgradient/operative';
import {
  Conversation,
  type ConversationHistory,
  createConversationHistory,
  getOwn,
} from 'conversationalist';

import {
  isPlainAuthorityRecord,
  resolveSessionOwner,
  SessionAgentConflictError,
  SessionOwnerConflictError,
} from './session-authority';
import { withClosedRowsOf } from './canceled-approvals';
import type { DiagnosticSink } from './bureau-types/options';
import { ContextArchivedError } from './bureau-errors';
import { displayedConversation } from './display-clock';
import { RUNNER_STATE_METADATA_KEY } from './external-runner-agent';
import { committedFireApprovalIds } from './scheduled-fire-review-state';

const BUREAU_AGENT_NAME = 'bureau';
const SESSION_PERSISTENCE_MAXIMUM_ATTEMPTS = 3;

export interface SessionPersistenceDependencies {
  readonly sessionStore: Pick<SessionStore, 'load' | 'update'> | undefined;
  readonly orphanedRunIds: Set<string>;
  readonly store: Pick<Store, 'getRun'>;
  readonly retryDelayMilliseconds: number;
  readonly sleep: (milliseconds: number) => Promise<void>;
  readonly diagnose: DiagnosticSink;
  readonly serializeError: (error: unknown) => string;
  /**
   * The runtime a new session is stamped on (COR-2009), so a chat's `createdAt` reads the Bureau's
   * clock like its `updatedAt`; the process's own services when absent.
   */
  readonly runtime?: RuntimeServices | undefined;
  /** The clock a chat's messages are stamped on, when the host gave one (COR-3319). */
  readonly displayClock?: RuntimeClock | undefined;
}

function messagesAreEqual(
  left: ConversationHistory['messages'][string],
  right: ConversationHistory['messages'][string],
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function appendConversationMessages(
  current: ConversationHistory,
  candidate: ConversationHistory,
  base: ConversationHistory,
): ConversationHistory {
  const baseIds = new Set(base.ids);
  const candidateIds = new Set(candidate.ids);
  const currentIds = new Set(current.ids);
  const currentPreservedIds = current.ids.filter((id) => candidateIds.has(id) || !baseIds.has(id));
  const candidateOnlyIds = candidate.ids.filter((id) => !currentIds.has(id));
  const ids = [...currentPreservedIds, ...candidateOnlyIds];
  const messages: Record<string, ConversationHistory['messages'][string]> = {};

  for (const id of ids) {
    const candidateMessage = getOwn(candidate.messages, id);
    const baseMessage = getOwn(base.messages, id);
    const message =
      candidateMessage &&
      (!baseMessage ||
        !messagesAreEqual(candidateMessage, baseMessage) ||
        !getOwn(current.messages, id))
        ? candidateMessage
        : (getOwn(current.messages, id) ?? candidateMessage);
    if (message) messages[id] = message;
  }

  for (const [position, id] of ids.entries()) {
    const message = getOwn(messages, id);
    if (message) messages[id] = { ...message, position };
  }

  return {
    ...current,
    metadata: { ...current.metadata, ...candidate.metadata },
    ids,
    messages,
    updatedAt: candidate.updatedAt,
  };
}

/** `base` with the rows it lacks from `candidate`, so a merge over it takes none of them as an edit. */
function withRowsOf(
  base: ConversationHistory,
  candidate: ConversationHistory,
): ConversationHistory {
  return {
    ...base,
    ids: [...new Set([...base.ids, ...candidate.ids])],
    messages: { ...candidate.messages, ...base.messages },
  };
}

function enumerableRecord(
  value: JSONValue | undefined,
  includeArrays: boolean,
): Record<string, JSONValue> {
  if (isPlainAuthorityRecord(value)) return value;
  if (includeArrays && Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value));
  }
  if (includeArrays && typeof value === 'string') {
    return Object.fromEntries(Object.entries(value));
  }
  return {};
}

function mergeMetadata(
  current: Record<string, JSONValue>,
  metadata: Record<string, JSONValue>,
): Record<string, JSONValue> {
  // Ownership maps remain durable after a run reaches a terminal state so
  // event-history authorization can resolve retained history. Maintenance,
  // rather than this write path, prunes entries below the retention floor.
  return {
    ...current,
    ...metadata,
    // The session's owner is written once, by the run that created it. A later
    // save, from any run, never replaces it.
    ...(current[SESSION_OWNER_METADATA_KEY] !== undefined
      ? { [SESSION_OWNER_METADATA_KEY]: current[SESSION_OWNER_METADATA_KEY] }
      : {}),
    ...(metadata['lastRequestAuthorities'] !== undefined
      ? {
          lastRequestAuthorities: {
            ...enumerableRecord(current['lastRequestAuthorities'], false),
            ...enumerableRecord(metadata['lastRequestAuthorities'], true),
          },
        }
      : {}),
    ...(metadata['lastRunOwningPrincipals'] !== undefined
      ? {
          lastRunOwningPrincipals: {
            ...enumerableRecord(current['lastRunOwningPrincipals'], false),
            ...enumerableRecord(metadata['lastRunOwningPrincipals'], true),
          },
        }
      : {}),
    // One entry per starting run, so concurrent starts each keep theirs.
    ...(metadata['steeringStartingRuns'] !== undefined
      ? {
          steeringStartingRuns: {
            ...enumerableRecord(current['steeringStartingRuns'], false),
            ...enumerableRecord(metadata['steeringStartingRuns'], true),
          },
        }
      : {}),
  };
}

function clearTerminalApprovalMetadata(
  metadata: Record<string, JSONValue>,
  runId: string,
  asked: ReadonlySet<string>,
): void {
  // The session records an approval before its step is saved, so a step that ran again under
  // another call leaves one behind that no step of the run asks for.
  const overrides = metadata['pendingApprovalOverrides'];
  if (isPlainAuthorityRecord(overrides)) {
    metadata['pendingApprovalOverrides'] = Object.fromEntries(
      Object.entries(overrides).filter(
        ([id]) => !id.startsWith(`approval:${runId}:`) || asked.has(id),
      ),
    );
  }
  // A terminal action-required run can still have a live approval review.
  // Retain its authority until that review resolves.
  if (asked.size > 0) return;
  if (isPlainAuthorityRecord(metadata['lastRequestAuthorities'])) {
    const { [runId]: _removed, ...remainingAuthorities } = metadata['lastRequestAuthorities'];
    metadata['lastRequestAuthorities'] = remainingAuthorities;
  }
}

/**
 * The session's marker of its latest run. A run's terminal save writes them only
 * while that run is still the latest (see `saveSession`'s `markerRunId`).
 */
const LAST_RUN_MARKER_KEYS = [
  'lastRunId',
  'lastRunStatus',
  'lastFinishReason',
  'lastError',
  'lastRunEndReason',
  // COR-3134 — the state an external agent's turn left belongs to the turn that holds the marker:
  // a stalled turn that ends after a newer one started must not put its older state over it.
  RUNNER_STATE_METADATA_KEY,
] as const;

/**
 * COR-2009 — why a session's last run ended when the run did not end itself: `host-stopped` is a
 * run the host's shutdown aborted, such as one interrupted by a restart. Written beside the run's
 * other marker keys (`lastRunEndReason`) on every aborted run, `null` when something else aborted
 * it, so a reason never outlives the run it names.
 */
export const SESSION_END_REASON_HOST_STOPPED = 'host-stopped';

/** The reasons {@link sessionEndReasonOf} can report. */
export const SESSION_END_REASONS = [SESSION_END_REASON_HOST_STOPPED] as const;

/** One of {@link SESSION_END_REASONS}. */
export type SessionEndReason = (typeof SESSION_END_REASONS)[number];

/**
 * Why the session whose metadata is `metadata` ended, or `null`: a reason is read only while the
 * last run is recorded as aborted, so a run started since, or one that ended on its own, reads none.
 */
export function sessionEndReasonOf(metadata: Record<string, JSONValue>): SessionEndReason | null {
  if (metadata['lastRunStatus'] !== 'aborted') return null;
  const reason = metadata['lastRunEndReason'];
  return (SESSION_END_REASONS as readonly unknown[]).includes(reason)
    ? (reason as SessionEndReason)
    : null;
}

function withoutLastRunMarker(metadata: Record<string, JSONValue>): Record<string, JSONValue> {
  const remaining: Record<string, JSONValue> = { ...metadata };
  for (const key of LAST_RUN_MARKER_KEYS) delete remaining[key];
  return remaining;
}

function clearCompletedRunMetadata(
  metadata: Record<string, JSONValue>,
  store: Pick<Store, 'getRun'>,
  // The run that is ending, when it is not the one the merged marker names.
  ending?: { readonly runId: string; readonly status: JSONValue | undefined },
): void {
  const runId = ending?.runId ?? metadata['lastRunId'];
  const status = ending === undefined ? metadata['lastRunStatus'] : ending.status;
  if (
    typeof runId !== 'string' ||
    (status !== 'completed' && status !== 'aborted' && status !== 'error')
  ) {
    return;
  }
  clearTerminalApprovalMetadata(
    metadata,
    runId,
    committedFireApprovalIds(runId, store.getRun(runId)?.steps ?? []),
  );
  // An ended run is no longer starting. Copied, never edited in place: the
  // map may still be the stored session's own object.
  const starting = metadata['steeringStartingRuns'];
  if (typeof starting === 'object' && starting !== null && !Array.isArray(starting)) {
    metadata['steeringStartingRuns'] = Object.fromEntries(
      Object.entries(starting).filter(([startingRunId]) => startingRunId !== runId),
    );
  }
}

export function createSessionPersistence(dependencies: SessionPersistenceDependencies) {
  const {
    sessionStore,
    orphanedRunIds,
    store,
    retryDelayMilliseconds,
    sleep,
    diagnose,
    serializeError,
    displayClock,
  } = dependencies;

  async function loadConversation(sessionId: string) {
    if (!sessionStore) {
      return {
        session: undefined,
        conversation: new Conversation(
          createConversationHistory({ id: sessionId }),
          displayedConversation(displayClock),
        ),
      };
    }

    const session = await sessionStore.load(sessionId);
    return {
      session,
      conversation: new Conversation(
        session?.conversationHistory ?? createConversationHistory({ id: sessionId }),
        displayedConversation(displayClock),
      ),
    };
  }

  async function saveSession(
    sessionId: string,
    conversation: Conversation,
    metadata: Record<string, JSONValue>,
    agentName?: string,
    baseConversationHistory: ConversationHistory = conversation.current,
    // The session incarnation the run was started (or recovered) against.
    // When given, the save applies only to that incarnation: another
    // process may have deleted the session without knowing this run exists,
    // and an upsert here would silently undo that deletion.
    expectedIncarnation?: string,
    // A run's terminal save names the run it belongs to. The marker of the session's
    // latest run (`lastRunId`, `lastRunStatus`, `lastFinishReason`, `lastError`) is
    // written only while the stored `lastRunId` is still that run, decided inside the
    // atomic update, as `markStartFailed` does: a save that lands late, or is retried
    // after a store error, must not make a newer run's session read as an older run's
    // outcome. Every other field is written as before.
    markerRunId?: string,
    // COR-2285: the save that starts a run refuses a session that is archived, decided inside the
    // atomic update, so an archive and a start racing on the session cannot both commit: the
    // archive is fenced on the revision this save moves. Every other save (a terminal save, a
    // recovery) lands on an archived session as on any other.
    startsRun?: boolean,
    // COR-2437: the start's own judgment of the session it starts on, decided inside the atomic
    // update; it throws to refuse the start, and answers with metadata to save with it, if any.
    // Only a save that starts a run takes one.
    startGuard?: (existing: AgentSession | undefined) => Record<string, JSONValue> | undefined,
  ): Promise<AgentSession | undefined> {
    if (!sessionStore) return undefined;
    const candidateRunId = metadata['lastRunId'];
    if (typeof candidateRunId === 'string' && orphanedRunIds.delete(candidateRunId)) {
      return undefined;
    }

    // The session as this save committed it: its incarnation is the one the
    // caller's run now belongs to, whatever replaces it afterwards.
    return sessionStore.update(sessionId, (existingSession: AgentSession | undefined) => {
      if (
        expectedIncarnation !== undefined &&
        existingSession?.incarnation !== expectedIncarnation
      ) {
        return undefined;
      }
      // A save that names an owner (the run that creates or continues the
      // session) must name the one the stored session has: this is decided inside
      // the atomic update, so a racing save cannot append to another owner's session.
      const incomingOwner = metadata[SESSION_OWNER_METADATA_KEY];
      if (
        existingSession !== undefined &&
        typeof incomingOwner === 'string' &&
        resolveSessionOwner(existingSession.metadata) !== incomingOwner
      ) {
        throw new SessionOwnerConflictError(sessionId);
      }
      if (
        startsRun === true &&
        existingSession !== undefined &&
        sessionArchivedAtOf(existingSession.metadata) !== null
      ) {
        throw new ContextArchivedError(sessionId);
      }
      const guarded = startsRun === true ? startGuard?.(existingSession) : undefined;
      const nextSession =
        existingSession ??
        createAgentSession({
          id: sessionId,
          agentName: agentName ?? BUREAU_AGENT_NAME,
          conversationHistory: conversation.current,
          runtime: dependencies.runtime,
        });
      // COR-1577 — a session is bound to the agent of the run that created it, so a later save
      // never changes it. `tasks.start` refuses a run that names another agent before it reaches
      // here; this is the same refusal for the run that lost a race to create the session, decided
      // against the stored session so it holds when two runs both saw none.
      if (
        existingSession !== undefined &&
        agentName !== undefined &&
        existingSession.agentName !== agentName
      ) {
        throw new SessionAgentConflictError(sessionId, existingSession.agentName, agentName);
      }
      const resolvedAgentName = nextSession.agentName;
      const storedRunId = existingSession?.metadata['lastRunId'];
      const newerRunHoldsMarker =
        markerRunId !== undefined && typeof storedRunId === 'string' && storedRunId !== markerRunId;
      // Another host can have written this run's end from its checkpoint, and an approval been
      // answered there since. The stored copy of a row this run added is then the newer one, as it
      // is once a newer run has the session, so this save only adds the ones that are missing. What
      // the run changed in the rows it started from is still saved.
      const endStored =
        newerRunHoldsMarker ||
        (markerRunId !== undefined &&
          storedRunId === markerRunId &&
          existingSession?.metadata['lastRunStatus'] !== 'running');
      const mergedMetadata = mergeMetadata(nextSession.metadata, {
        ...(newerRunHoldsMarker ? withoutLastRunMarker(metadata) : metadata),
        ...guarded,
      });
      // The ending run's own approval state is released even when it no longer holds
      // the marker. A save that names no run ends none, and releases nothing (COR-3683).
      if (candidateRunId !== undefined) {
        clearCompletedRunMetadata(
          mergedMetadata,
          store,
          newerRunHoldsMarker
            ? { runId: markerRunId, status: metadata['lastRunStatus'] }
            : undefined,
        );
      }

      const conversationHistory = existingSession
        ? appendConversationMessages(
            existingSession.conversationHistory,
            conversation.current,
            endStored
              ? withRowsOf(baseConversationHistory, conversation.current)
              : baseConversationHistory,
          )
        : conversation.current;
      const saved = {
        ...nextSession,
        agentName: resolvedAgentName,
        conversationHistory,
        metadata: mergedMetadata,
      };
      // COR-3728: a run that was canceled can bring the question its cancel closed.
      return markerRunId === undefined ? saved : withClosedRowsOf(saved, markerRunId);
    });
  }

  const inFlight = new Set<Promise<void>>();

  /**
   * Starts a terminal session save without holding up the run's terminal
   * event. The save is tracked so `drain()` can land it before shutdown stops
   * the producers its outbox entry is replayed through.
   */
  function persistSessionUpdate(
    saveSessionUpdate: () => Promise<unknown>,
    context: { runId: string; sessionId: string; status: 'completed' | 'error' | 'aborted' },
  ): Promise<void> {
    const persisting = (async () => {
      let lastError: unknown;
      for (let attempt = 1; attempt <= SESSION_PERSISTENCE_MAXIMUM_ATTEMPTS; attempt += 1) {
        try {
          await saveSessionUpdate();
          return;
        } catch (error) {
          lastError = error;
          if (attempt < SESSION_PERSISTENCE_MAXIMUM_ATTEMPTS) {
            try {
              await sleep(retryDelayMilliseconds);
            } catch (sleepError) {
              lastError = sleepError;
              break;
            }
          }
        }
      }
      diagnose({
        level: 'error',
        scope: 'session-persistence',
        message: `[bureau] Failed to persist ${context.status} session state for run ${context.runId} in session ${context.sessionId}: ${serializeError(lastError)}`,
      });
    })();
    inFlight.add(persisting);
    void persisting.finally(() => inFlight.delete(persisting));
    // Resolves once the save has landed or been given up on; never rejects.
    return persisting;
  }

  /**
   * Resolves once every terminal session save already started has settled.
   * Only saves are awaited, never the runs that start them, so a run that
   * ignores its abort cannot hold shutdown open.
   */
  async function drain(): Promise<void> {
    while (inFlight.size > 0) {
      await Promise.allSettled(inFlight);
    }
  }

  return { loadConversation, saveSession, persistSessionUpdate, drain };
}
