/**
 * Run ownership (COR-2376 slice S12): the one reader of what a held run is attributed to, the
 * owner of record of a run, a schedule, a session and any other owned resource, and the readers of
 * what a schedule's recorded input says. Built by `constructBureau` and reached only through
 * `createBureau`; the event history, review records, run operations and schedule operations ask
 * it who owns a thing. `runOwner` and `ownerOf` are also read above the seam block, inside
 * callbacks, which is lazy.
 */
import {
  AUDIT_AGENT_OWNER_PREFIX,
  AUDIT_HOOK_OWNER_PREFIX,
  AUDIT_HOST_OWNER_ID,
  AUDIT_SCHEDULE_OWNER_PREFIX,
  AUDIT_SESSION_OWNER_PREFIX,
  AUDIT_SKILL_SOURCE_OWNER_PREFIX,
  AUDIT_TOOL_SOURCE_OWNER_PREFIX,
  AUDIT_WORKER_DEPLOYMENT_OWNER_PREFIX,
  AUDIT_WORKFLOW_OWNER_PREFIX,
} from '../audit-trail';
import type { AgentDefinitions } from '../agent-catalog';
import type { BureauCore } from './core';
import { KEYS, decode } from '@lostgradient/weft';
import type { OwnedResource } from '../bureau-types/facade';
import type { PendingReview, ReviewResolutionFields } from '../bureau-types/reviews';
import { type RunAttribution, serializeUnknownError } from '../serialization';
import { type ScheduledAgentRunInput, isScheduledAgentRunInput } from '@lostgradient/operative';
import { readScheduleChat, type ScheduleBlocker, type ScheduleChatReading } from '../schedule-chat';
import { startOfRun } from '../workflow-run-start';
import { ownerOrLocal } from '../owner-of-record';
import type { ApprovalRun } from '../approval-authority';
import { type RunStarter, recordedStarter } from '../run-starter';
import { type StoredTaskOrigin, taskOriginParentOf } from '../task-origin';
import { resolvePersistedRunOwningPrincipal, resolveSessionOwner } from '../session-authority';
import { scheduleInputPreview } from '../schedule-input-preview';
import {
  AGENT_SCHEDULE_WORKFLOW_TYPE,
  scheduleStarterOf,
  storedAgentInputOf,
  workflowScheduleOwnerOf,
} from '../workflow-schedule';

/** The callables run ownership reads from elsewhere in `constructBureau`. */
export interface RunOwnershipPeers {
  /** Reads one review by id. */
  readonly getReview: (id: string) => Promise<(PendingReview & ReviewResolutionFields) | undefined>;
}

/** Builds the run ownership of one Bureau. Synchronous, and registers nothing. */
export function createRunOwnership<D extends AgentDefinitions>(
  core: BureauCore<D>,
  peers: RunOwnershipPeers,
) {
  const { store, runtime, runAttribution } = core;

  /**
   * COR-1588 — the one reader of what a held run is attributed to: its recorded attribution,
   * with a `principal` it lacks filled from the handle's liveness owner. A live `bureau.run()`
   * dispatch that is not durable seeds no attribution, but its handle's liveness snapshot carries
   * the principal it was given. `runOwner` and every serialized `principal` (`RunSummary`,
   * `RunDetail`) read it here, so the owner the AG-UI mount authorizes on is the owner the run
   * reports.
   */
  function attributionOf(runId: string): RunAttribution | undefined {
    const recorded = runAttribution.get(runId);
    if (recorded?.principal !== undefined) return recorded;
    return recorded;
  }

  /**
   * COR-718 — the owner of record of a run: where it already lives
   * (`runAttribution`, rehydrated from the session's `lastRunOwningPrincipals`
   * after a restart), or a child run's own record. `undefined` for an id that
   * names no run this Bureau knows.
   */
  async function runOwner(runId: string): Promise<string | undefined> {
    if (runAttribution.get(runId) !== undefined || store.getRun(runId) !== undefined) {
      return ownerOrLocal(attributionOf(runId)?.principal);
    }
    const child = await core.childTopologyStore.get(runId);
    if (child !== undefined) return ownerOrLocal(child.principal);
    // A schedule fire's attribution is released when the fire settles. Its owner is
    // then the one its workflow was started with, which is the schedule's: the
    // engine keeps the fire's `ScheduledAgentRunInput`, `principal` included.
    if (!runtime.durable) return undefined;
    const fire = await runtime.durable.engine.get(runId);
    // COR-2546: what started a run is Weft's record of the fire and the tag Bureau's own start set,
    // never the input, which a schedule's caller writes. An `agentRun` names its owner in its input
    // below, and is not read here.
    const start =
      fire !== null && fire !== undefined && fire.type !== AGENT_SCHEDULE_WORKFLOW_TYPE
        ? await startOfRun(runtime.durable.engine, fire)
        : undefined;
    // COR-2546: a run a schedule a caller made fired belongs to that schedule's owner, whatever
    // became of its workflow, and never to the deployment.
    if (start?.scheduleId !== null && start?.scheduleId !== undefined) {
      const scheduleCaller = await callerScheduleOwner(start.scheduleId);
      if (scheduleCaller !== undefined) return scheduleCaller;
    }
    // COR-1527: an instance of a workflow file belongs to the deployment's owner of record, as the
    // file does.
    if (
      fire !== null &&
      fire !== undefined &&
      core.workflowRuntime !== undefined &&
      (await core.workflowRuntime.isWorkflowType(fire.type))
    ) {
      return start?.origin?.kind === 'person'
        ? start.origin.principal
        : core.workflowRuntime.workflows.owner;
    }
    // COR-2546: only an `agentRun` names its owner in its input. A code workflow's input is the
    // caller's own, and can be shaped like an agent's.
    if (
      fire !== null &&
      fire.type === AGENT_SCHEDULE_WORKFLOW_TYPE &&
      isScheduledAgentRunInput(fire.input)
    ) {
      return ownerOrLocal(fire.input.principal);
    }
    // COR-1580: a session run another process created after this one booted. Its owner is the one
    // its session recorded for it, found through the session its durable input names.
    const sessionRunOwner = await persistedSessionRunOwner(runId, fire?.input);
    if (sessionRunOwner !== undefined) return sessionRunOwner;
    // COR-1579: a `bureau.run()` run another process holds is in none of the maps above, but its
    // durable recovery record names who started it.
    const catalog = await runtime.classifyCatalogRecoveredRun(runId);
    return catalog.attribution === undefined
      ? undefined
      : ownerOrLocal(catalog.attribution.principal);
  }

  const { keyWords } = core.runContributors;

  /**
   * Records, before words from a caller reach run or workflow instance `runId`, that they came from a
   * key. It then counts as one a key began, and so does what it starts from there. Words from a
   * person change nothing. Rejects when it could not be recorded, and the words are then not to be
   * delivered.
   *
   * What the run is part of is not marked, since no run that another waits on takes words: an
   * attempt of a goal and an agent step of a workflow ask no question and take no input.
   */
  async function recordWords(runId: string, from: RunStarter | undefined): Promise<void> {
    if (from === 'api-key') await keyWords.record(runId, from);
  }

  /**
   * How run `runId` began: `api-key` once it took words from a key, what the last writer of a
   * workflow file counts as for an instance its own schedule fired, and else as its record says:
   * its task's, its claim's for one whose task is not admitted yet, or, for a workflow instance, the
   * tag its start set, else the schedule that fired it, or the instance it is part of or a fork of.
   * `undefined` for a run a person began and for one whose record does not say. Rejects when the
   * records cannot be read.
   */
  async function runStarter(runId: string): Promise<RunStarter | undefined> {
    const recorded = await keyWords.recorded(runId);
    if (recorded !== undefined) return recorded;
    const task = await core.tasks.record(runId);
    if (task !== undefined) return task.startedBy;
    const claim = await runtime.loadCatalogRunRecoveryRecord(runId);
    if (claim.status === 'found') return claim.record.startedBy;
    if (claim.status === 'read-error') throw claim.error;
    const instance = await runtime.durable?.engine.get(runId);
    if (runtime.durable === undefined || instance === null || instance === undefined) {
      return undefined;
    }
    const start = await startOfRun(runtime.durable.engine, instance);
    if (start.scheduleId === null) {
      // An instance another instance started is part of that one, and a fork goes on with its source.
      const source = instance.parentWorkflowId ?? instance.forkedFrom?.workflowId;
      return start.startedBy === undefined && source !== undefined
        ? await runStarter(source)
        : start.startedBy;
    }
    if (start.startedBy !== undefined) return start.startedBy;
    const schedule = await storedScheduleRecord(start.scheduleId);
    return schedule === undefined ? undefined : scheduleStarterOf(schedule);
  }

  /** How the goal, run or workflow instance that `origin` names began, for the run it starts. */
  async function starterOfOrigin(origin: StoredTaskOrigin): Promise<RunStarter | undefined> {
    const parent = taskOriginParentOf(origin);
    if (parent === null) return undefined;
    if (origin.kind !== 'goal') return runStarter(parent);
    const goal = await core.goalsComposition.goals.get(parent);
    return goal?.startedBy;
  }

  /** What `BureauOptions.approvalAuthority` is asked about: `runId` as its records describe it. */
  async function approvalRunOf(runId: string): Promise<ApprovalRun> {
    const owner = ownerOrLocal(await runOwner(runId));
    const record = await core.tasks.record(runId);
    return {
      owner,
      runId,
      agentName: record?.agentName ?? attributionOf(runId)?.agentName,
      startedBy: recordedStarter(await runStarter(runId), owner),
    };
  }

  /**
   * Whether an API key began run `runId`, for the rules `BureauOptions.approvalAuthority` brings;
   * always `false` without the option.
   */
  async function isKeyRun(runId: string): Promise<boolean> {
    if (core.options.approvalAuthority === undefined) return false;
    const { startedBy } = await approvalRunOf(runId);
    return startedBy === 'api-key';
  }

  /** The session a durable run's input names, as a session run's `createRun` recorded it. */
  function durableInputSessionId(input: unknown): string | undefined {
    const sessionId =
      typeof input === 'object' && input !== null
        ? (input as { sessionId?: unknown }).sessionId
        : undefined;
    return typeof sessionId === 'string' ? sessionId : undefined;
  }

  /**
   * COR-1580 — the owner a session recorded for one of its runs (`lastRunOwningPrincipals`), when
   * the run's durable input names that session; `undefined` when either is missing.
   */
  async function persistedSessionRunOwner(
    runId: string,
    input: unknown,
  ): Promise<string | undefined> {
    const sessionId = durableInputSessionId(input);
    if (sessionId === undefined || !runtime.sessionStore) return undefined;
    const session = await runtime.sessionStore.load(sessionId);
    if (session === undefined) return undefined;
    const principal = resolvePersistedRunOwningPrincipal(session.metadata, runId);
    if (principal === undefined) return undefined;
    // A deleted run keeps its session entry (so its `run.removed` event stays owned), but it has
    // no owner to authorize against: it fails closed as AB-313 decided, wherever it was deleted.
    const removed = await core.eventHistoryInstance?.latestDeletionMarker({
      kind: 'run',
      id: runId,
    });
    return removed === undefined ? ownerOrLocal(principal) : undefined;
  }

  /** The stored state of schedule `scheduleId` as far as ownership reads it, or `undefined`. */
  async function storedScheduleRecord(
    scheduleId: string,
  ): Promise<{ workflowType?: unknown; input?: unknown; metadata?: unknown } | undefined> {
    if (!runtime.durable) return undefined;
    const bytes = await runtime.durable.engine.storage.get(KEYS.schedule(scheduleId));
    if (!bytes) return undefined;
    const state: unknown = decode(bytes);
    if (typeof state !== 'object' || state === null) return undefined;
    return state;
  }

  /**
   * COR-2546 — the owner of a schedule a caller made for a workflow, from its metadata, or from the
   * principal of its agent input once an update has moved it to run an agent (which keeps the owner
   * and clears the metadata), so the runs it started as a workflow keep their owner. `undefined` for
   * any other schedule, including a workflow file's own.
   */
  async function callerScheduleOwner(scheduleId: string): Promise<string | undefined> {
    const record = await storedScheduleRecord(scheduleId);
    if (record === undefined) return undefined;
    const workflowOwner = workflowScheduleOwnerOf(record);
    if (workflowOwner !== undefined) return workflowOwner;
    const agentInput = storedAgentInputOf(record);
    return agentInput === undefined ? undefined : ownerOrLocal(agentInput.principal);
  }

  /** COR-718 — the owner a schedule recorded in its `ScheduledAgentRunInput.principal`. */
  async function scheduleOwner(scheduleId: string): Promise<string | undefined> {
    if (!runtime.durable) return undefined;
    // COR-1527: a workflow file's schedule belongs to the deployment's owner of record.
    if (
      core.workflowRuntime !== undefined &&
      (await core.workflowRuntime.scheduleExists(scheduleId))
    ) {
      return core.workflowRuntime.workflows.owner;
    }
    const record = await storedScheduleRecord(scheduleId);
    if (record === undefined) return undefined;
    // COR-2546: the owner of a schedule a caller made for a workflow is in its metadata, never its
    // input, which the workflow receives as the caller wrote it.
    const workflowOwner = workflowScheduleOwnerOf(record);
    if (workflowOwner !== undefined) return workflowOwner;
    // Only an agent schedule has an owner; the local default applies to one that
    // names no principal, never to some other workflow's schedule on the same engine.
    const input = storedAgentInputOf(record);
    return input === undefined ? undefined : ownerOrLocal(input.principal);
  }

  /**
   * The stored input of an agent schedule, or `undefined` when there is no such schedule, when it
   * is a workflow file's (which runs no agent of its own), or when no durable engine is composed.
   */
  async function readScheduledAgentInput(
    scheduleId: string,
  ): Promise<ScheduledAgentRunInput | undefined> {
    if (!runtime.durable) return undefined;
    if (
      core.workflowRuntime !== undefined &&
      (await core.workflowRuntime.scheduleExists(scheduleId))
    ) {
      return undefined;
    }
    const bytes = await runtime.durable.engine.storage.get(KEYS.schedule(scheduleId));
    if (!bytes) return undefined;
    const state: unknown = decode(bytes);
    if (typeof state !== 'object' || state === null) return undefined;
    const record = state as { workflowType?: unknown; input?: unknown; metadata?: unknown };
    // COR-2546: a schedule a caller made for a workflow runs no agent, whatever shape its input has.
    if (workflowScheduleOwnerOf(record) !== undefined) return undefined;
    return storedAgentInputOf(record);
  }

  /**
   * The agent an agent schedule runs, read from the stored input beside the owner. Only the name
   * leaves here: the input's text is {@link getScheduleInputPreview}'s, and its session stays in
   * storage. A workflow file's schedule runs no agent of its own, so it has none.
   */
  async function getScheduleAgentName(scheduleId: string): Promise<string | undefined> {
    const stored = await readScheduledAgentInput(scheduleId);
    return stored?.agentName;
  }

  /**
   * The start of the text an agent schedule sends each fire, at most 500 characters and ending in
   * `…` when it was cut, so a schedule can be told by what it says (see
   * {@link scheduleInputPreview}); an input of media alone has none, and its schedule has no
   * preview.
   */
  async function getScheduleInputPreview(scheduleId: string): Promise<string | undefined> {
    const stored = await readScheduledAgentInput(scheduleId);
    if (stored === undefined) return undefined;
    return scheduleInputPreview(stored.input);
  }

  /**
   * Why a schedule won't start: its workflow's file stopped parsing (COR-2009), or its fires can't
   * go on in their chat (COR-3729).
   */
  async function getScheduleBlocker(scheduleId: string): Promise<ScheduleBlocker | undefined> {
    const workflowBlocker = await core.workflowRuntime?.scheduleBlocker(scheduleId);
    if (workflowBlocker !== undefined) return workflowBlocker;
    let reading: ScheduleChatReading | undefined;
    try {
      reading = await readScheduleChat(runtime, scheduleId);
    } catch (error) {
      // One chat that can't be read says nothing of its schedule, and hides no other schedule: the
      // schedule is served without a blocker, and can still be paused.
      core.diagnose({
        level: 'error',
        scope: 'schedules',
        message: `[bureau] Could not read the chat of schedule "${scheduleId}": ${serializeUnknownError(error)}`,
        cause: error,
      });
    }
    if (reading?.cause === undefined) return undefined;
    return { kind: reading.cause, status: reading.held ? 'active' : reading.status };
  }

  /** Whether every fire of an agent schedule continues one session; only the boolean leaves here. */
  async function getScheduleContinuesChat(scheduleId: string): Promise<boolean | undefined> {
    const stored = await readScheduledAgentInput(scheduleId);
    if (stored === undefined) return undefined;
    return stored.sessionId !== undefined;
  }

  async function sessionOwner(sessionId: string): Promise<string | undefined> {
    const session = await runtime.sessionStore?.load(sessionId);
    return session === undefined ? undefined : resolveSessionOwner(session.metadata);
  }

  async function ownerOf(resource: OwnedResource): Promise<string | undefined> {
    switch (resource.kind) {
      case 'run':
        return runOwner(resource.id);
      case 'session':
        return sessionOwner(resource.id);
      case 'goal': {
        const goal = await core.goalsComposition.goals.get(resource.id);
        return goal === undefined ? undefined : ownerOrLocal(goal.principal);
      }
      case 'schedule':
        return scheduleOwner(resource.id);
      case 'review': {
        const review = await peers.getReview(resource.id);
        return review === undefined ? undefined : runOwner(review.runId);
      }
      case 'audit': {
        const { runId, detail } = resource;
        if (runId.startsWith(AUDIT_SCHEDULE_OWNER_PREFIX)) {
          return scheduleOwner(runId.slice(AUDIT_SCHEDULE_OWNER_PREFIX.length));
        }
        if (runId === AUDIT_HOST_OWNER_ID) {
          // COR-2009 — the host has no owner field: its own records (`host.started`) belong to the
          // deployment's owner, so the owner's audit log lists "Server started".
          return ownerOrLocal(undefined);
        }
        if (runId.startsWith(AUDIT_AGENT_OWNER_PREFIX)) {
          // COR-1526 — an agent file has no owner field: it belongs to the deployment's owner.
          return ownerOrLocal(undefined);
        }
        if (runId.startsWith(AUDIT_WORKER_DEPLOYMENT_OWNER_PREFIX)) {
          // COR-1813 — a worker deployment has no owner field: it belongs to the deployment's owner.
          return ownerOrLocal(undefined);
        }
        if (runId.startsWith(AUDIT_SKILL_SOURCE_OWNER_PREFIX)) {
          // COR-1818 — a skill source has no owner field: the owner who changed its trust is
          // recorded on the entry, and a record without one belongs to the deployment's owner.
          const recorded =
            typeof detail === 'object' && detail !== null
              ? (detail as { owner?: unknown }).owner
              : undefined;
          return typeof recorded === 'string' ? recorded : ownerOrLocal(undefined);
        }
        if (runId.startsWith(AUDIT_TOOL_SOURCE_OWNER_PREFIX)) {
          // COR-1930 — a saved tool source has no owner field: the owner who changed it is
          // recorded on the entry, and a record without one belongs to the deployment's owner.
          const recorded =
            typeof detail === 'object' && detail !== null
              ? (detail as { owner?: unknown }).owner
              : undefined;
          return typeof recorded === 'string' ? recorded : ownerOrLocal(undefined);
        }
        if (runId.startsWith(AUDIT_WORKFLOW_OWNER_PREFIX)) {
          // COR-1529 — a workflow file has no owner field: it belongs to the deployment's owner.
          return ownerOrLocal(undefined);
        }
        if (runId.startsWith(AUDIT_HOOK_OWNER_PREFIX)) {
          // COR-1939 — read from the entry, never from the hook, which may be gone.
          const recorded =
            typeof detail === 'object' && detail !== null
              ? (detail as { owner?: unknown }).owner
              : undefined;
          return typeof recorded === 'string' ? recorded : undefined;
        }
        if (runId.startsWith(AUDIT_SESSION_OWNER_PREFIX)) {
          // Read from the entry, never from the session: it may be gone, or
          // recreated under another owner since the deletion.
          const recorded =
            typeof detail === 'object' && detail !== null
              ? (detail as { owner?: unknown }).owner
              : undefined;
          return typeof recorded === 'string' ? recorded : undefined;
        }
        return runOwner(runId);
      }
    }
  }

  return {
    attributionOf,
    runOwner,
    recordWords,
    runStarter,
    starterOfOrigin,
    approvalRunOf,
    isKeyRun,
    durableInputSessionId,
    scheduleOwner,
    readScheduledAgentInput,
    getScheduleAgentName,
    getScheduleBlocker,
    getScheduleInputPreview,
    getScheduleContinuesChat,
    sessionOwner,
    ownerOf,
  };
}
