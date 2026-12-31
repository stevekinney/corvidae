/**
 * Schedule operations (COR-2376 slice S5): create, read, list, pause, resume, reassign, cancel,
 * update, skip, run now and the missed-fire list of a schedule, with the transition outbox that
 * records each change to its history. Built by `constructBureau` and reached only through
 * `createBureau`. The missed-fire replay and the boot tail call into it, so its factory runs
 * before the construction `try` block.
 */
import { AUDIT_SCHEDULE_OWNER_PREFIX } from '../audit-trail';
import type { AgentDefinitions } from '../agent-catalog';
import type { BureauCore } from './core';
import {
  BureauError,
  ScheduleLocatorUnavailableError,
  UnknownScheduleAgentError,
  UnknownScheduleWorkflowError,
  toBadRequest,
} from '../bureau-errors';
import type {
  CreateScheduleOptions,
  DurableScheduleDefinition,
  DurableScheduleUpdate,
  DurableWorkflowScheduleDefinition,
  ScheduleActor,
  ScheduleRevisionGuard,
} from '../bureau-types/schedules';
import {
  AgentScheduledEvent,
  InvalidScheduleError,
  ScheduleCancelledEvent,
  SchedulePausedEvent,
  ScheduleResumedEvent,
  type ScheduleTick,
  type ScheduledAgentRunInput,
  createAgentScheduler,
  isScheduledAgentRunInput,
} from '@lostgradient/operative';
import { type BatchOperation, storageConditionalBatch } from '@lostgradient/storage';
import {
  type Engine,
  KEYS,
  type ScheduleSpec,
  ScheduleStaleRevisionError,
  type ScheduleTransitionOptions,
  type ScheduleUpdateOptions,
  decode,
} from '@lostgradient/weft';
import {
  type PendingScheduleTransition,
  SCHEDULE_TRANSITION_KEY_PREFIX,
  type ScheduleTransitionKind,
  decodeScheduleTransition,
  scheduleTransitionKey,
  scheduleTransitionKeyPrefix,
  scheduleTransitionOperation,
} from '../schedule-transition-outbox';
import {
  captureRunWorkspaceAuthority,
  mayUseAutomationInput,
  recoverRunWorkspaceAuthority,
  validateRunWorkspaceAuthority,
} from '../run-authority.ts';
import {
  canonicalJson,
  type DefinitionEditor,
  DEPLOYMENT_EDITOR,
  editorOfActor,
  UNKNOWN_EDITOR,
} from '../definition-editor';
import { markEventActor } from '../event-actor';
import {
  createScheduleEditors,
  decidingScheduleInput,
  storedScheduleState,
  type StoredScheduleState,
} from '../schedule-editor';
import { markEventSource } from '../event-source';
import { ownerFromPrincipal, ownerOrLocal } from '../owner-of-record';
import { type RunStarter, startedByField } from '../run-starter';
import { bureauNameOf, weftNameOf } from '../namespaced-identifier';
import {
  AGENT_SCHEDULE_WORKFLOW_TYPE,
  parseWorkflowScheduleId,
  scheduleStarterOf,
  scheduleTrigger,
  storedAgentInputOf,
  storedScheduleInput,
  workflowScheduleBinding,
  workflowScheduleMetadata,
  workflowScheduleOwnerOf,
} from '../workflow-schedule';
import { WorkflowInputInvalidError } from '../workflow-schema';
import { z } from 'zod';
import {
  rejectReservedIdentifier,
  rejectUnopenableNewSessionIdentifier,
  replaceInputText,
} from '../run-request-validation';
import { resolveWorkspaceOwner } from '../http/workspace-principal.ts';
import { serializeUnknownError } from '../serialization';
import { deletedContextRefusal, readContextTombstone } from '../context-tombstone';
import {
  readScheduleChat,
  readScheduleChatHold,
  removeEndedChatHolds,
  removesChatHold,
  ScheduleChatUnavailableError,
  whileHeldForChat,
  writesChatHold,
} from '../schedule-chat';
import { startScheduleTick } from '../schedule-tick';
import { toScheduleSpec } from '../schedule-spec';
import { unopenableNewSessionIdentifierReason } from '../reserved-identifiers';
import type { EngineScheduleRecords } from '../schedules/engine-schedules';
import { notingPressedRun } from '../schedule-hand-run';
import { runStarterTag } from '../workflow-run-start';
import type { AgentExecutionDriver, AgentExecutionSchedules } from '../weft-execution-driver';

/** The callables schedule operations reads from elsewhere in `constructBureau`. */
export interface ScheduleOperationsPeers {
  readonly engineScheduleOccurrences: EngineScheduleRecords['occurrences'];
  /** The hook origin a run was started by, if any. */
  readonly hookOriginOfRun: (runId: string) => Promise<string | undefined>;
  /** How a run began, when a person did not begin it. */
  readonly runStarter: (runId: string) => Promise<RunStarter | undefined>;
  /** The stored input of an agent schedule, if it has one. */
  readonly readScheduledAgentInput: (
    scheduleId: string,
  ) => Promise<ScheduledAgentRunInput | undefined>;
  /** The owner of a stored session, if it exists. */
  readonly sessionOwner: (sessionId: string) => Promise<string | undefined>;
  /** Durable cutover admission for a registration that can otherwise race the rename scan. */
  readonly beginSavedAgentScheduleWrite: (
    agentName: string,
    scheduleId: string,
    retainMember?: boolean,
  ) => Promise<void>;
  /** Releases that admission only after the engine registration and its synchronous event settle. */
  readonly finishSavedAgentScheduleWrite: (agentName: string, scheduleId: string) => Promise<void>;
}

/** Builds the schedule operations of one Bureau. Synchronous, and registers nothing. */
export function createScheduleOperations<D extends AgentDefinitions>(
  core: BureauCore<D>,
  peers: ScheduleOperationsPeers,
) {
  const { workspace, runtimeServices, emitter, runtime, diagnose } = core;
  const scheduleEditors = createScheduleEditors(
    () => runtime.durable?.engine,
    core.definitionEditors,
  );

  /**
   * A schedule may continue only a chat its own owner holds, so a session that is another owner's,
   * or, under a workspace Bureau, one that does not exist, is answered as not found. Creating and
   * updating a schedule share this check, because every fire of one that fails it is `unavailable`.
   */
  async function refuseScheduleSessionOfAnotherOwner(
    sessionId: string,
    owner: string,
  ): Promise<void> {
    // COR-3729: the ID of a deleted chat stays taken, so no fire could go on in it.
    const tombstone =
      runtime.kv === undefined ? undefined : await readContextTombstone(runtime.kv, sessionId);
    if (tombstone !== undefined) throw deletedContextRefusal(sessionId, owner, tombstone);
    const held = await peers.sessionOwner(sessionId);
    // Outside a workspace a schedule may name a chat that isn't made yet: its first fire makes it.
    if (held === undefined ? workspace !== undefined : held !== owner) {
      throw new BureauError(`Session "${sessionId}" not found`, 'NOT_FOUND');
    }
  }

  /** How often a change of a schedule's hold reads again after the schedule changed under it. */
  const CHAT_HOLD_ATTEMPTS = 5;

  /**
   * COR-3729 — runs `change`, which reads a schedule and writes on what it read, again when the
   * schedule changed in between. A caller that named the revision it read, as `named`, is refused
   * when the schedule is at another.
   */
  async function onCurrentSchedule(change: () => Promise<void>, named?: number): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await change();
      } catch (error) {
        if (!(error instanceof ScheduleStaleRevisionError) || attempt >= CHAT_HOLD_ATTEMPTS)
          throw error;
        if (named !== undefined && error.currentRevision !== named) throw error;
      }
    }
  }

  /** `transition` with `operation` in the same batch. */
  function alsoWriting(
    transition: ScheduleTransitionOptions,
    operation: BatchOperation,
  ): ScheduleTransitionOptions {
    return {
      ...transition,
      additionalOperations: [...(transition.additionalOperations ?? []), operation],
    };
  }

  /**
   * COR-3729 — holds schedule `scheduleId` when its fires can't go on in their chat, and lets it go
   * when they can again, or when it runs in no chat. A hold is the engine's pause with a record of
   * its own in the same batch, so the schedule starts nothing and is told apart from one a person
   * paused, which this never resumes. Each write is fenced by the revision it was decided at, and is
   * in the schedule's history like any pause and resume.
   */
  function reviewScheduleChat(scheduleId: string): Promise<void> {
    return onCurrentSchedule(async () => {
      const engine = runtime.durable?.engine;
      const reading = await readScheduleChat(runtime, scheduleId);
      if (engine === undefined || reading === undefined) return;
      const { status, revision, held, cause } = reading;
      const guard = { expectedRevision: revision };
      if (cause !== undefined && status === 'active') {
        // The pause of the schedule at `revision` commits the next one, exactly: it is refused at any
        // other. A revision read afterwards could be that of a change made since.
        const hold = writesChatHold(scheduleId, revision + 1);
        await transitionSchedule('schedule.paused', scheduleId, guard, (transition) =>
          engine.pauseSchedule(scheduleId, alsoWriting(transition, hold)),
        );
      } else if (cause === undefined && held) {
        await transitionSchedule('schedule.resumed', scheduleId, guard, (transition) =>
          engine.resumeSchedule(scheduleId, {
            ...alsoWriting(transition, removesChatHold(scheduleId)),
            // A person's pause of a held schedule removes the record and leaves the revision.
            extraConditions: [whileHeldForChat(scheduleId, revision)],
            onExtraConditionsLost: () =>
              new ScheduleStaleRevisionError(scheduleId, revision, revision),
          }),
        );
      }
    });
  }

  /**
   * COR-3729 — the engine's update of a schedule, which carries the hold for its chat along: an
   * update raises the revision, and the record names the one the schedule is paused at. It is fenced
   * by the revision and the record the hold was read at, so it reads again when either changed: a
   * person's pause ends the hold and leaves the revision, and the update then carries nothing.
   */
  function updateEngineSchedule(
    engine: Pick<Engine, 'storage' | 'updateSchedule'>,
    scheduleId: string,
    spec: ScheduleSpec,
    options: ScheduleUpdateOptions,
  ): Promise<void> {
    const { expectedRevision: named } = options;
    return onCurrentSchedule(async () => {
      const hold = await readScheduleChatHold(engine, scheduleId);
      // An update that names another revision is the engine's to refuse.
      if (hold === undefined || (named !== undefined && named !== hold.revision)) {
        return engine.updateSchedule(scheduleId, spec, options);
      }
      const { revision } = hold;
      const current = { ...options, expectedRevision: revision };
      if (!hold.held) return engine.updateSchedule(scheduleId, spec, current);
      return engine.updateSchedule(scheduleId, spec, {
        ...current,
        additionalOperations: [writesChatHold(scheduleId, revision + 1)],
        extraConditions: [whileHeldForChat(scheduleId, revision)],
        onExtraConditionsLost: () => new ScheduleStaleRevisionError(scheduleId, revision, revision),
      });
    }, named);
  }

  /**
   * COR-3729 — reviews schedules in the background, for a caller that must not wait for them or fail
   * with them. One that is not reviewed starts nothing in its chat either: its next fire is refused
   * and asks again.
   */
  function reviewInBackground(review: () => Promise<void>): void {
    runtimeServices.deferred.track(review().catch(diagnoseChatReview), 'schedule-chat-review');
  }

  function diagnoseChatReview(error: unknown): void {
    diagnose({
      level: 'error',
      scope: 'schedules',
      message: `[bureau] Could not review the chat of a schedule: ${serializeUnknownError(error)}`,
      cause: error,
    });
  }

  /** COR-3729 — a fire of `scheduleId` was refused for its chat. */
  function scheduleChatRefused(scheduleId: string): void {
    reviewInBackground(() => reviewScheduleChat(scheduleId));
  }

  /** COR-3729 — chat `sessionId` was deleted, archived or unarchived: reviews what continues it. */
  function scheduleChatChanged(sessionId: string): void {
    const engine = runtime.durable?.engine;
    if (engine === undefined) return;
    reviewInBackground(async () => {
      for (let offset = 0; ;) {
        const page = await engine.listSchedules({ offset, limit: 100 });
        for (const { id } of page.items) {
          const input = await peers.readScheduledAgentInput(id);
          if (input?.sessionId === sessionId) await reviewScheduleChat(id);
        }
        offset += page.items.length;
        if (page.items.length === 0 || offset >= page.total) return;
      }
    });
  }

  /** COR-3729 — refuses to start a schedule whose fires can't go on in their chat. */
  async function refuseUnusableScheduleChat(scheduleId: string): Promise<void> {
    const reading = await readScheduleChat(runtime, scheduleId);
    if (reading?.cause !== undefined) throw new ScheduleChatUnavailableError(reading.cause);
  }

  /**
   * Whether the owner may keep a schedule's recurring chat. A chat that is not made yet is theirs
   * to make, as the first fire of a schedule that Bureau named a chat for does; one that exists
   * must be theirs.
   */
  async function mayContinueScheduleSession(
    sessionId: string | undefined,
    owner: string,
  ): Promise<boolean> {
    if (sessionId === undefined) return true;
    const held = await peers.sessionOwner(sessionId);
    return held === undefined || held === owner;
  }

  async function createSchedule(
    definition: DurableScheduleDefinition,
    scheduleOptions?: CreateScheduleOptions,
    // COR-1879 — the plugin whose host API creates the schedule; its `schedule.created` names it.
    source?: string,
    // COR-3421: whether that plugin's `start` is what creates it, which no caller can say.
    atStartup = false,
  ): Promise<import('@lostgradient/weft').ScheduleSummary | undefined> {
    definition = structuredClone(definition);
    // The caller's own options are read once, here, before the first await (COR-2545).
    const actor = actorNow(scheduleOptions?.actor);
    // COR-3421: a run whose tool creates the schedule is its editor, else whoever asked.
    const createdByRun = scheduleOptions?.createdByRun;
    const givenStarter = scheduleOptions?.startedBy;
    const editor = atStartup
      ? DEPLOYMENT_EDITOR
      : editorOfActor(createdByRun === undefined ? actor?.principal : `agent-run:${createdByRun}`);
    // A chat Bureau names itself is unguessable and not yet made, so it is not another owner's to
    // refuse: the schedule's first fire makes it, owned by the schedule's owner.
    const allocatedChat = definition.continueChat === true;
    if (allocatedChat) {
      if (definition.sessionId !== undefined) {
        throw new BureauError('"continueChat" and "sessionId" cannot both be given', 'BAD_REQUEST');
      }
      definition.sessionId = runtimeServices.identifiers.next('session');
    }
    if (definition.sessionId !== undefined) {
      rejectReservedIdentifier('"sessionId"', definition.sessionId.trim());
      // A schedule's session is made by its first fire when none exists yet. Only `.` and `..` are
      // refused for one that does not, so any other id is read only for its owner, below.
      if (unopenableNewSessionIdentifierReason('"sessionId"', definition.sessionId.trim())) {
        const held = await runtime.sessionStore?.load(definition.sessionId.trim());
        rejectUnopenableNewSessionIdentifier(
          '"sessionId"',
          definition.sessionId.trim(),
          held !== undefined,
        );
      }
    }
    const owner = ownerFromPrincipal(definition.principal, toBadRequest);
    if (definition.sessionId !== undefined && !allocatedChat) {
      await refuseScheduleSessionOfAnotherOwner(definition.sessionId.trim(), owner);
    }
    const workspaceAuthority =
      workspace === undefined ? undefined : await captureRunWorkspaceAuthority(workspace, owner);
    if (workspace !== undefined && workspaceAuthority === undefined)
      throw new BureauError('Workspace authority unavailable.', 'CONFLICT');
    if (!runtime.durable) return undefined;
    // COR-1667 — resolve the name the way a fire does (`agentCatalog.find`, which includes file
    // agents), so a typo is refused now instead of as `missing-agent` at the first fire. An agent
    // that goes missing later still fails at fire time, unchanged.
    // COR-3235: looked up as the person the schedule runs for; one naming nobody is the
    // deployment's own.
    if (
      core.agentCatalog.find(definition.agentName) === undefined ||
      (await core.isAgentWithheld?.(definition.principal, definition.agentName)) === true
    ) {
      throw new UnknownScheduleAgentError(
        definition.agentName,
        await core.workerRefusalOf(definition.principal, definition.agentName),
      );
    }
    // A schedule a run makes began as that run did.
    const startedBy =
      givenStarter ??
      (createdByRun === undefined ? undefined : await peers.runStarter(createdByRun));
    // The durable admission and rename reservation are one conditional transaction in the journal.
    // Once this succeeds the schedule writer wins: the rename cannot scan past an uncommitted
    // registration, and this operation holds the record through Weft's synchronous created event.
    // Use the Bureau's identifier source even when no hook origin exists (COR-2952).
    const scheduleId = runtimeServices.identifiers.next('schedule');
    await peers.beginSavedAgentScheduleWrite(definition.agentName, scheduleId);
    // Register a native weft schedule that fires the `agentRun` workflow on each
    // tick. The fire path is wired through `resolveRunServices`' scheduled-fire
    // branch (see runtime-composition.ts): each tick builds fresh run deps from
    // the ScheduledAgentRunInput, seeds the prompt, and runs the agent (#109).
    //
    // Definition validation (blank recurring session, overlap 'allow' + recurring
    // session) lives in `createAgentSchedule` — the single chokepoint every caller
    // (bureau, AgentScheduler, the scheduleSelf tool) routes through — so it cannot
    // be bypassed. We surface its `InvalidScheduleError` as a BAD_REQUEST (400).
    //
    // Passing this bureau's own `emitter` here (unlike `pauseSchedule`/
    // `resumeSchedule`/`cancelSchedule` below, which dispatch directly) forwards
    // `createAgentSchedule`'s `AgentScheduledEvent` (`schedule.created`, AB-298)
    // straight onto it, exactly once for the fresh registration this call makes —
    // no separate dispatch needed here.
    const scheduler = createAgentScheduler({
      engine: runtime.durable.engine,
      // COR-1879: the internal variant a plugin's host API uses marks what it forwards. COR-2545: a
      // caller who asked for the schedule is marked on its `schedule.created`, for the audit trail.
      emitter:
        source === undefined && actor === undefined
          ? emitter
          : {
              dispatch: (event) => {
                const sourced = source === undefined ? event : markEventSource(event, source);
                return emitter.dispatch(
                  actor !== undefined && sourced instanceof AgentScheduledEvent
                    ? markEventActor(sourced, actor)
                    : sourced,
                );
              },
            },
    });
    // COR-1952: a schedule a hook-started run creates records the hook before it exists, under an
    // id minted here, so no fire can run before its origin is readable.
    let hookOrigin: string | undefined;
    let handle;
    try {
      hookOrigin =
        scheduleOptions?.createdByRun === undefined || core.scheduleHookOrigins === undefined
          ? undefined
          : await peers.hookOriginOfRun(scheduleOptions.createdByRun);
      if (hookOrigin !== undefined) {
        await core.scheduleHookOrigins!.recordSchedule(scheduleId, hookOrigin);
      }
      handle = await scheduler.schedule(definition.agentName, {
        id: scheduleId,
        spec: toScheduleSpec(definition.spec),
        input: definition.input,
        ...(definition.description !== undefined ? { description: definition.description } : {}),
        ...(definition.sessionId !== undefined ? { session: definition.sessionId } : {}),
        ...(definition.overlap !== undefined ? { overlap: definition.overlap } : {}),
        ...(definition.timeZone !== undefined ? { timeZone: definition.timeZone } : {}),
        principal: owner,
        ...startedByField(startedBy),
        ...(workspaceAuthority === undefined ? {} : { workspaceAuthority }),
      });
    } catch (error) {
      // Nothing was registered under the id, so its origin names no schedule.
      if (hookOrigin !== undefined) await core.scheduleHookOrigins?.clearSchedule(scheduleId);
      if (error instanceof InvalidScheduleError) {
        toBadRequest(error.message);
      }
      throw error;
    } finally {
      await peers.finishSavedAgentScheduleWrite(definition.agentName, scheduleId);
    }
    await scheduleEditors.created(scheduleId, editor);
    // The schedule is already registered at this point — a `describe()`
    // rejection here means only its locator (summary) is unavailable, not
    // that registration failed. Wrap it in a typed error naming the
    // `scheduleId` instead of letting `AgentScheduleHandle.describe()`'s bare
    // `Error('Schedule … no longer exists.')` propagate untyped.
    try {
      return await handle.describe();
    } catch (cause) {
      throw new ScheduleLocatorUnavailableError(handle.id, { cause });
    }
  }

  /**
   * COR-2546 — the kind of workflow `identifier` names when a schedule may run it: the targets
   * `bureau.workflows.start` accepts, a code workflow a plugin contributed or a ready, unpaused
   * workflow file. `undefined` for anything else, which includes the Bureau's own `agentRun`, goal
   * and tick workflows, and every Bureau that has no workflow directory.
   */
  function startableWorkflowKind(identifier: string): 'code' | 'file' | undefined {
    const workflows = core.workflowRuntime?.workflows;
    if (workflows === undefined) return undefined;
    try {
      workflows.assertStartable(identifier);
    } catch (error) {
      if (error instanceof BureauError && error.code === 'NOT_FOUND') return undefined;
      throw error;
    }
    return workflows.codeList().some((code) => code.id === identifier) ? 'code' : 'file';
  }

  /**
   * COR-2546 — what Weft stores as the input of a schedule of a workflow of `kind`: a code workflow
   * receives `workflowInput` as it is, and a workflow file the trigger envelope its own schedule's
   * fires start it with, carrying `workflowInput` as its `input`.
   */
  function scheduledWorkflowInput(
    kind: 'code' | 'file',
    scheduleId: string,
    workflowInput: unknown,
  ): unknown {
    return kind === 'file' ? scheduleTrigger(scheduleId, workflowInput) : workflowInput;
  }

  /**
   * COR-2546 — the kind of `identifier`, refused as {@link UnknownScheduleWorkflowError} when a
   * schedule may not run it, and `input` refused as `bureau.workflows.start` would refuse it, both
   * before anything is stored. An `input` of `undefined` is one the schedule keeps, and is not judged.
   */
  function assertWorkflowTarget(identifier: string, input: unknown): 'code' | 'file' {
    if (input !== undefined && !z.json().safeParse(input).success) {
      throw new BureauError('"workflowInput" must be a JSON value', 'BAD_REQUEST');
    }
    const kind = startableWorkflowKind(identifier);
    if (kind === undefined) throw new UnknownScheduleWorkflowError(identifier);
    const issues =
      input === undefined ? [] : core.workflowRuntime!.workflows.inputIssues(identifier, input);
    if (issues.length > 0) throw new WorkflowInputInvalidError(identifier, issues);
    return kind;
  }

  /**
   * COR-2546 — registers a schedule that starts a workflow: the owner goes in the schedule's Weft
   * `metadata`, so the workflow's input is the caller's own and carries no `principal`. The id is
   * minted here, without the prefix of a workflow file's own schedule, so Bureau never reads the
   * schedule as the file's, and a workflow file's trigger envelope can name it.
   */
  async function createWorkflowSchedule(
    definition: DurableWorkflowScheduleDefinition,
    options?: Pick<CreateScheduleOptions, 'actor' | 'startedBy'>,
  ): Promise<import('@lostgradient/weft').ScheduleSummary | undefined> {
    const workflowInput: unknown = structuredClone(definition.workflowInput ?? null);
    const startedBy = options?.startedBy;
    const owner = ownerFromPrincipal(definition.principal, toBadRequest);
    // Who asks is read with the definition, before the first await (COR-2545).
    const actor = actorNow(options?.actor);
    const editor = editorOfActor(actor?.principal);
    if (!runtime.durable) return undefined;
    if (workspace !== undefined) {
      // A workspace schedule carries the authority of its owner, which an input the workflow
      // receives as written has no place for.
      throw new BureauError('A workspace Bureau does not schedule workflows', 'CONFLICT');
    }
    const kind = assertWorkflowTarget(definition.workflowType, workflowInput);
    const scheduleId = runtimeServices.identifiers.next('schedule');
    const engine = runtime.durable.engine;
    const spec = toScheduleSpec(definition.spec);
    await engine.schedule(
      weftNameOf(definition.workflowType),
      scheduledWorkflowInput(kind, scheduleId, workflowInput),
      spec,
      {
        id: scheduleId,
        ...(definition.description === undefined ? {} : { description: definition.description }),
        ...(definition.overlap === undefined ? {} : { overlap: definition.overlap }),
        ...(definition.timeZone === undefined ? {} : { timeZone: definition.timeZone }),
        metadata: workflowScheduleMetadata(owner, startedBy),
      },
    );
    await scheduleEditors.created(scheduleId, editor);
    // The schedule exists from here, so its creation is announced before the locator read below
    // can fail: its audit trail then has a creation beside its pause, resume and cancel.
    const created = new AgentScheduledEvent({
      workflowType: definition.workflowType,
      scheduleId,
      spec,
    });
    emitter.dispatch(actor === undefined ? created : markEventActor(created, actor));
    // The schedule is registered, so a read that fails or finds nothing loses only its locator.
    let summary;
    try {
      summary = await engine.getSchedule(scheduleId);
    } catch (cause) {
      throw new ScheduleLocatorUnavailableError(scheduleId, { cause });
    }
    if (summary === null) throw new ScheduleLocatorUnavailableError(scheduleId);
    return summary;
  }

  /**
   * COR-2009 — starts the schedule tick that records what the scheduler did, naming the schedule by
   * its description as it is now. Best effort: a tick that cannot be recorded is diagnosed and never
   * holds up the fire or the notice it records.
   */
  async function recordScheduleTick(
    scheduleId: string,
    tickOf: (scheduleName: string | null) => ScheduleTick,
  ): Promise<void> {
    const engine = runtime.durable?.engine;
    if (engine === undefined) return;
    try {
      const schedule = await engine.getSchedule(scheduleId);
      await startScheduleTick(engine, tickOf(schedule?.description ?? null));
    } catch (error) {
      diagnose({
        level: 'warn',
        scope: 'schedules',
        message: `[bureau] Could not record the schedule tick of schedule "${scheduleId}":`,
        cause: error,
      });
    }
  }

  async function getSchedule(
    scheduleId: string,
  ): Promise<import('@lostgradient/weft').ScheduleSummary | null | undefined> {
    if (!runtime.durable) return undefined;
    return runtime.durable.engine.getSchedule(scheduleId);
  }

  async function listSchedules(
    filter?: import('@lostgradient/weft').ScheduleFilter,
  ): Promise<
    | import('@lostgradient/weft').PaginatedResult<import('@lostgradient/weft').ScheduleSummary>
    | undefined
  > {
    if (!runtime.durable) return undefined;
    return runtime.durable.engine.listSchedules(filter);
  }

  /**
   * COR-1527 — a workflow file owns its schedule, so a write to it through the schedule methods is
   * answered as if the schedule did not exist; the workflow's own operations are the only way to
   * change it.
   */
  function refuseWorkflowSchedule(scheduleId: string): void {
    if (core.workflowRuntime !== undefined && parseWorkflowScheduleId(scheduleId) !== undefined) {
      throw new BureauError(`Schedule "${scheduleId}" does not exist`, 'NOT_FOUND');
    }
  }

  async function reassignSchedule(
    scheduleId: string,
    request: {
      readonly administrator: string;
      readonly targetOwner: string;
      readonly expectedRevision: number;
    },
  ): Promise<true | undefined> {
    const { administrator, targetOwner, expectedRevision } = request;
    if (workspace === undefined)
      throw new BureauError('Workspace authority unavailable.', 'CONFLICT');
    const durable = runtime.durable;
    if (durable === undefined) return undefined;
    const snapshot = await durable.engine.getSchedule(scheduleId);
    if (snapshot?.revision !== expectedRevision)
      throw new BureauError('Schedule revision changed.', 'CONFLICT');
    // COR-2546: a schedule of a workflow carries no workspace authority to move.
    if (workflowScheduleOwnerOf(snapshot) !== undefined)
      throw new BureauError('Schedule not found.', 'NOT_FOUND');
    const input = await storedScheduleInput(durable.engine, scheduleId);
    if (
      typeof input !== 'object' ||
      input === null ||
      Array.isArray(input) ||
      (!isScheduledAgentRunInput(input) &&
        (parseWorkflowScheduleId(scheduleId) === undefined ||
          Reflect.get(input, 'kind') !== 'schedule'))
    )
      throw new BureauError('Schedule not found.', 'NOT_FOUND');
    const previous = workflowScheduleBinding(input).workspaceAuthority;
    if (previous === undefined || previous.workspaceId !== workspace.workspaceId)
      throw new BureauError('Workspace authority unavailable.', 'CONFLICT');
    const target = await resolveWorkspaceOwner(workspace, targetOwner);
    const admin = await resolveWorkspaceOwner(workspace, administrator);
    if (
      admin === undefined ||
      !admin.capabilities.includes('workspace:manage') ||
      target === undefined ||
      target.actorKind === 'service'
    )
      throw new BureauError('Workspace authority unavailable.', 'CONFLICT');
    const next = {
      version: 1 as const,
      workspaceId: target.workspaceId,
      actorId: target.actorId,
      authorizingOwner: target.owner,
      membershipRevision: target.membershipRevision,
    };
    const transition: PendingScheduleTransition = {
      kind: 'schedule.paused',
      scheduleId,
      committedAtMs: runtimeServices.clock.now(),
      reassignment: {
        workspaceId: workspace.workspaceId,
        previousActor: previous.actorId,
        nextActor: target.actorId,
        administrator: admin.actorId,
        previousRevision: expectedRevision,
        nextRevision: expectedRevision + 1,
      },
    };
    const key = scheduleTransitionKey(
      transition,
      runtimeServices.identifiers.next('schedule-transition'),
    );
    await durable.engine.replaceScheduleInput(
      scheduleId,
      { ...input, workspaceAuthority: next, authorityHold: 'reassigned' },
      {
        expectedRevision,
        // Who the schedule now runs as is a person's to resume, so a hold for its chat ends here.
        additionalOperations: [
          scheduleTransitionOperation(key, transition),
          removesChatHold(scheduleId),
        ],
      },
    );
    try {
      await recordPendingScheduleTransitions(scheduleTransitionKeyPrefix(scheduleId));
    } catch {
      diagnose({
        level: 'error',
        scope: 'durable-maintenance',
        message: 'Schedule reassignment audit remains pending for maintenance.',
      });
    }
    return true;
  }

  async function pauseInvalidSchedule(scheduleId: string): Promise<void> {
    if (workspace === undefined || runtime.durable === undefined) return;
    const snapshot = await runtime.durable.engine.getSchedule(scheduleId);
    if (snapshot?.status !== 'active') return;
    // COR-2546: a schedule of a workflow has no authority to check, and its input is the caller's.
    if (workflowScheduleOwnerOf(snapshot) !== undefined) return;
    const input = await storedScheduleInput(runtime.durable.engine, scheduleId);
    if (typeof input !== 'object' || input === null || Array.isArray(input)) return;
    if (!isScheduledAgentRunInput(input) && parseWorkflowScheduleId(scheduleId) === undefined) {
      if (snapshot.workflowType === 'agentRun')
        await runtime.durable.engine.pauseSchedule(scheduleId, {
          expectedRevision: snapshot.revision,
        });
      return;
    }
    let binding;
    try {
      binding = workflowScheduleBinding(input);
    } catch {
      await runtime.durable.engine.pauseSchedule(scheduleId, {
        expectedRevision: snapshot.revision,
      });
      return;
    }
    const authority = await recoverRunWorkspaceAuthority(
      workspace,
      binding.workspaceAuthority,
      isScheduledAgentRunInput(input) ? input.principal : 'anonymous:local',
    );
    // COR-3729: a chat the owner can't go on in says nothing of their authority, so it holds the
    // schedule for its chat, and the schedule goes on once it continues in another.
    const reading =
      authority === undefined || binding.authorityHold !== undefined
        ? undefined
        : await readScheduleChat(runtime, scheduleId);
    if (reading?.cause !== undefined) return reviewScheduleChat(scheduleId);
    const usableInput =
      !isScheduledAgentRunInput(input) ||
      (authority !== undefined &&
        (await mayContinueScheduleSession(input.sessionId, authority.authorizingOwner)) &&
        (await mayUseAutomationInput(
          input.input,
          runtime.mediaOptionsFor(authority.authorizingOwner, 'session').contentSourceResolver,
        )));
    if (authority !== undefined && binding.authorityHold === undefined && usableInput) {
      if (binding.workspaceAuthority === undefined)
        await runtime.durable.engine.replaceScheduleInput(
          scheduleId,
          { ...input, workspaceAuthority: authority },
          { expectedRevision: snapshot.revision, status: 'active' },
        );
      return;
    }
    await runtime.durable.engine.replaceScheduleInput(
      scheduleId,
      { ...input, authorityHold: binding.authorityHold ?? 'revoked' },
      { expectedRevision: snapshot.revision },
    );
  }

  async function pauseInvalidSchedules(): Promise<void> {
    if (runtime.durable === undefined) return;
    let offset = 0;
    for (;;) {
      const page = await runtime.durable.engine.listSchedules({ offset, limit: 100 });
      for (const schedule of page.items) {
        // COR-3729: a hold ends here when the process that should have ended it stopped before it
        // could. One chat that can't be read keeps no other schedule from its review.
        if (schedule.status === 'paused')
          await reviewScheduleChat(schedule.id).catch((error: unknown) =>
            diagnoseChatReview(error),
          );
        else await pauseInvalidSchedule(schedule.id);
      }
      offset += page.items.length;
      if (page.items.length === 0 || offset >= page.total) break;
    }
    // COR-3729: a host that doesn't know the record of a hold ends the hold and leaves the record.
    await removeEndedChatHolds(runtime.durable.engine).catch((error: unknown) =>
      diagnoseChatReview(error),
    );
  }

  /**
   * A pause its owner asked for. A schedule a caller made for a workflow is paused as one step of the
   * workflow runtime's apply, which drops the hold that may have paused it already (COR-2546): the
   * engine's pause of a paused schedule writes nothing, so the revision the hold recorded would
   * stay, and the release would resume a schedule whose owner was told it is paused.
   */
  async function pauseSchedule(
    scheduleId: string,
    guard?: ScheduleRevisionGuard,
  ): Promise<true | undefined> {
    guard = guardNow(guard);
    const durable = runtime.durable;
    if (!durable) return undefined;
    refuseWorkflowSchedule(scheduleId);
    const snapshot = await durable.engine.getSchedule(scheduleId);
    const workflowRuntime = core.workflowRuntime;
    if (
      snapshot !== null &&
      workflowRuntime !== undefined &&
      workflowScheduleOwnerOf(snapshot) !== undefined
    ) {
      return workflowRuntime.pauseCallerSchedule(scheduleId, () =>
        pauseScheduleOfPerson(scheduleId, guard),
      );
    }
    return pauseScheduleOfPerson(scheduleId, guard);
  }

  /**
   * COR-3729 — a person's pause, which ends a hold for the schedule's chat, so nothing resumes the
   * schedule later. The engine's pause of a paused schedule writes nothing, so a held one is paused
   * by removing the record of the hold. Both are fenced by the state that was read, and read again
   * when it changed in between, so a pause that is answered as done stays done. One that names a
   * revision is refused once the schedule is at another.
   */
  async function pauseScheduleOfPerson(
    scheduleId: string,
    guard: ScheduleRevisionGuard | undefined,
  ): Promise<true | undefined> {
    const engine = runtime.durable?.engine;
    if (engine === undefined) return undefined;
    const pause = async () => {
      const hold = await readScheduleChatHold(engine, scheduleId);
      const expectedRevision = guard?.expectedRevision ?? hold?.revision;
      if (hold?.held !== true) {
        const current = {
          ...guard,
          ...(expectedRevision === undefined ? {} : { expectedRevision }),
        };
        await transitionSchedule('schedule.paused', scheduleId, current, (transition) =>
          engine.pauseSchedule(scheduleId, alsoWriting(transition, removesChatHold(scheduleId))),
        );
        return;
      }
      const stale = () =>
        new ScheduleStaleRevisionError(scheduleId, expectedRevision!, hold.revision);
      if (expectedRevision !== hold.revision) throw stale();
      await transitionSchedule('schedule.paused', scheduleId, guard, async (transition) => {
        const written = await storageConditionalBatch(
          engine.storage,
          [hold.unchanged, whileHeldForChat(scheduleId, hold.revision)],
          [...(transition.additionalOperations ?? []), removesChatHold(scheduleId)],
        );
        if (!written) throw stale();
      });
    };
    await onCurrentSchedule(pause, guard?.expectedRevision);
    return true;
  }

  /**
   * The engine's pause with its history and audit record, outside the workflow runtime's apply. The
   * runtime holds a schedule through this, from inside the apply: {@link pauseSchedule} would wait
   * for the apply it runs in.
   */
  async function pauseScheduleOfHold(
    scheduleId: string,
    guard?: ScheduleRevisionGuard,
  ): Promise<true | undefined> {
    const durable = runtime.durable;
    if (!durable) return undefined;
    refuseWorkflowSchedule(scheduleId);
    await transitionSchedule('schedule.paused', scheduleId, guard, (transition) =>
      durable.engine.pauseSchedule(scheduleId, transition),
    );
    return true;
  }

  async function resumeSchedule(
    scheduleId: string,
    guard?: ScheduleRevisionGuard,
  ): Promise<true | undefined> {
    guard = guardNow(guard);
    const durable = runtime.durable;
    if (!durable) return undefined;
    refuseWorkflowSchedule(scheduleId);
    // A schedule held for a workflow that cannot be started stays held until it can, and one whose
    // chat takes no fire until it continues in another.
    await refuseUnstartableWorkflowSchedule(scheduleId);
    await refuseUnusableScheduleChat(scheduleId);
    if (workspace === undefined) {
      const kept = await keepScheduleStarter(
        scheduleId,
        guard,
        ({ status }) => status === 'paused',
      );
      // COR-3729: a person's resume ends a hold too, so a later pause isn't taken for one.
      await transitionSchedule('schedule.resumed', scheduleId, kept, (transition) =>
        durable.engine.resumeSchedule(
          scheduleId,
          alsoWriting(transition, removesChatHold(scheduleId)),
        ),
      );
    } else {
      const snapshot = await durable.engine.getSchedule(scheduleId);
      const input = await peers.readScheduledAgentInput(scheduleId);
      const authority = await validateRunWorkspaceAuthority(workspace, input?.workspaceAuthority);
      if (
        snapshot === null ||
        input === undefined ||
        authority === undefined ||
        !(await mayContinueScheduleSession(input.sessionId, authority.authorizingOwner)) ||
        !(await mayUseAutomationInput(
          input.input,
          runtime.mediaOptionsFor(authority.authorizingOwner, 'session').contentSourceResolver,
        ))
      ) {
        throw new BureauError('Workspace authority unavailable.', 'CONFLICT');
      }
      const { authorityHold: _hold, ...held } = input;
      const resumed: ScheduledAgentRunInput = {
        ...held,
        ...startedByField(
          held.startedBy ?? (snapshot.status === 'paused' ? guard?.startedBy : undefined),
        ),
      };
      await transitionSchedule('schedule.resumed', scheduleId, guard, (transition) =>
        durable.engine.replaceScheduleInput(scheduleId, resumed, {
          ...alsoWriting(transition, removesChatHold(scheduleId)),
          expectedRevision: transition.expectedRevision ?? snapshot.revision,
          status: 'active',
        }),
      );
    }
    return true;
  }

  async function cancelSchedule(
    scheduleId: string,
    guard?: ScheduleRevisionGuard & { readonly dryRun?: boolean | undefined },
  ): Promise<true | undefined> {
    const durable = runtime.durable;
    if (!durable) return undefined;
    refuseWorkflowSchedule(scheduleId);
    if (guard?.dryRun === true) {
      // What Weft's serialized write checks before it changes anything, read without a write: the
      // schedule is there and is at the revision the caller expected.
      const state = await durable.engine.getSchedule(scheduleId);
      if (state === null || state === undefined) {
        throw new BureauError(`Schedule "${scheduleId}" does not exist`, 'NOT_FOUND');
      }
      if (guard.expectedRevision !== undefined && guard.expectedRevision !== state.revision) {
        throw new ScheduleStaleRevisionError(scheduleId, guard.expectedRevision, state.revision);
      }
      return true;
    }
    await transitionSchedule('schedule.cancelled', scheduleId, guard, (transition) =>
      durable.engine.cancelSchedule(
        scheduleId,
        alsoWriting(transition, removesChatHold(scheduleId)),
      ),
    );
    return true;
  }

  /**
   * COR-194 — commits a schedule transition with its pending record in the same storage write
   * (`schedule-transition-outbox.ts`), then records it. A transition Weft finds nothing to do for
   * (pausing a schedule that is not active, resuming an active one) writes nothing, the pending
   * record included, so it is neither recorded nor dispatched. A record that cannot be written
   * now stays pending for the boot pass, and the transition itself still succeeds: it committed.
   */
  async function transitionSchedule(
    kind: ScheduleTransitionKind,
    scheduleId: string,
    guard: ScheduleRevisionGuard | undefined,
    apply: (transition: ScheduleTransitionOptions) => Promise<void>,
  ): Promise<void> {
    const transition: PendingScheduleTransition = {
      kind,
      scheduleId,
      committedAtMs: runtimeServices.clock.now(),
      ...(guard?.actor === undefined ? {} : { actor: pendingActorOf(guard.actor) }),
    };
    const key = scheduleTransitionKey(
      transition,
      runtimeServices.identifiers.next('schedule-transition'),
    );
    await apply({
      ...scheduleTransitionOptions(guard),
      additionalOperations: [scheduleTransitionOperation(key, transition)],
    });
    // Everything after the commit is a failure to record, never a failure of the transition. The
    // schedule's whole pending queue is drained, so this transition is recorded behind any earlier
    // one still pending; when Weft wrote nothing, the queue holds nothing of this call's.
    try {
      await recordPendingScheduleTransitions(scheduleTransitionKeyPrefix(scheduleId));
    } catch (error) {
      diagnose({
        level: 'error',
        scope: 'durable-maintenance',
        message: `[bureau] Could not record ${kind} for schedule "${scheduleId}"; it stays pending for the next drain: ${serializeUnknownError(error)}`,
        cause: error,
      });
    }
  }

  /**
   * COR-194 — records one pending schedule transition in durable history and the audit trail under
   * its own key as the dedupe key, removes the pending record, then dispatches the live event. A
   * write that fails rejects before the pending record is removed, so the transition is recorded
   * at a later attempt and, through the dedupe key, only once.
   */
  async function recordScheduleTransition(
    key: string,
    transition: PendingScheduleTransition,
  ): Promise<void> {
    // A scan's snapshot can be stale: another process's drain may have recorded and removed the
    // key since.
    if ((await runtime.durable!.engine.storage.get(key)) === null) return;
    const { kind, scheduleId, committedAtMs, actor } = transition;
    const recordKind = transition.reassignment === undefined ? kind : 'schedule.reassigned';
    const detail = { scheduleId, ...transition.reassignment };
    // COR-2545: who asked is on the audit entry, and the panel they asked through is in its detail.
    const auditDetail =
      actor?.panelUri === undefined ? detail : { ...detail, panelUri: actor.panelUri };
    await core.eventHistoryInstance?.record(
      { kind: 'schedule', id: scheduleId },
      recordKind,
      detail,
      {
        dedupeKey: key,
        emittedAtMs: committedAtMs,
      },
    );
    await core.auditTrailInstance?.record({
      runId: `${AUDIT_SCHEDULE_OWNER_PREFIX}${scheduleId}`,
      type: recordKind,
      detail: auditDetail,
      ...(actor === undefined ? {} : { principal: actor.principal }),
      timestampMs: committedAtMs,
      dedupeKey: key,
    });
    await runtime.durable!.engine.storage.delete(key);
    const record = { dedupeKey: key, committedAtMs };
    try {
      emitter.dispatch(
        kind === 'schedule.paused'
          ? new SchedulePausedEvent(scheduleId, record)
          : kind === 'schedule.resumed'
            ? new ScheduleResumedEvent(scheduleId, record)
            : new ScheduleCancelledEvent(scheduleId, record),
      );
    } catch (error) {
      // A `bureau.toObservable()` subscriber has no isolation of its own (see `drainOutboxEntry`).
      diagnose({
        level: 'error',
        scope: 'durable-maintenance',
        message: `[bureau] A bureau.toObservable() subscriber threw on ${kind} for schedule "${scheduleId}":`,
        cause: error,
      });
    }
  }

  /**
   * COR-3185 — announces a schedule the execution engine created, as {@link createSchedule}
   * announces one Weft created: `schedule.created`, marked with the plugin and the caller that
   * asked for it, which the event history and the audit trail record from the emitter.
   */
  function announceEngineScheduleCreated(
    scheduleId: string,
    definition: DurableScheduleDefinition,
    actor: ScheduleActor | undefined,
    source: string | undefined,
  ): void {
    const created = new AgentScheduledEvent({
      agentName: definition.agentName,
      scheduleId,
      spec: toScheduleSpec(definition.spec),
      ...(definition.sessionId === undefined ? {} : { sessionId: definition.sessionId.trim() }),
    });
    const sourced = source === undefined ? created : markEventSource(created, source);
    emitter.dispatch(actor === undefined ? sourced : markEventActor(sourced, actor));
  }

  /**
   * COR-3185 — the engine that runs this Bureau's agent schedules, whose pending transitions the
   * drain asks about before it records one, and the transitions this process is still asking for
   * or saw applied.
   */
  let engineSchedules: AgentExecutionSchedules | undefined;
  const engineTransitionsInFlight = new Set<string>();
  const engineTransitionsApplied = new Set<string>();

  /**
   * COR-3185 — a pause, resume or cancel of a schedule the execution engine runs, recorded through
   * the outbox Weft's transitions go through, so its history entry, audit entry and live event are
   * Weft's. The engine cannot write the pending record in its own commit, as Weft does, so the
   * record is written first, under a key the engine keeps when the transition changes the
   * schedule: a transition that changed nothing has its record removed, and one whose answer was
   * lost is recorded by a later drain only once the engine says it applied it. A failure after the
   * engine's commit is a failure to record, never a failure of the transition.
   */
  async function engineScheduleTransition(
    kind: ScheduleTransitionKind,
    scheduleId: string,
    guard: ScheduleRevisionGuard | undefined,
    apply: (transitionKey: string | undefined, targetRunId?: string) => Promise<boolean>,
  ): Promise<boolean> {
    const storage = runtime.durable?.engine.storage;
    if (storage === undefined) return apply(undefined);
    const engineRunId = await engineSchedules?.transitionTarget(scheduleId);
    if (engineRunId === undefined) throw new Error('The schedule controller Run is unavailable');
    const transition: PendingScheduleTransition = {
      kind,
      scheduleId,
      committedAtMs: runtimeServices.clock.now(),
      engineRunId,
      ...(guard?.actor === undefined ? {} : { actor: pendingActorOf(guard.actor) }),
    };
    const key = scheduleTransitionKey(
      transition,
      runtimeServices.identifiers.next('schedule-transition'),
    );
    // Held before the record is written, so no drain of this process asks about it meanwhile.
    engineTransitionsInFlight.add(key);
    let changed: boolean | undefined;
    try {
      await storage.batch([scheduleTransitionOperation(key, transition)]);
      changed = await apply(key, engineRunId);
      return changed;
    } finally {
      try {
        // Another process's drain may have asked before the engine applied it, and removed it.
        if (changed === true) await storage.batch([scheduleTransitionOperation(key, transition)]);
        if (changed === false) await storage.delete(key);
      } catch (error) {
        diagnose({
          level: 'error',
          scope: 'durable-maintenance',
          message: `[bureau] Could not keep the pending ${kind} of schedule "${scheduleId}": ${serializeUnknownError(error)}`,
          cause: error,
        });
      }
      engineTransitionsInFlight.delete(key);
      if (changed === true) engineTransitionsApplied.add(key);
      try {
        if (changed !== false) {
          await recordPendingScheduleTransitions(scheduleTransitionKeyPrefix(scheduleId));
        }
      } catch (error) {
        diagnose({
          level: 'error',
          scope: 'durable-maintenance',
          message: `[bureau] Could not record ${kind} for schedule "${scheduleId}"; it stays pending for the next drain: ${serializeUnknownError(error)}`,
          cause: error,
        });
      }
    }
  }

  /**
   * COR-3185 — how the Bureau records what the engine `engine` does to its schedules, as it records
   * what Weft does to its own: `schedule.created`, a transition, an update, and each occurrence.
   */
  function engineScheduleRecords(
    execution: Pick<AgentExecutionDriver, 'schedules'> | undefined,
  ): EngineScheduleRecords {
    engineSchedules = execution?.schedules;
    return {
      workspace: workspace !== undefined,
      beginAgentWrite: (agentName, scheduleId) =>
        peers.beginSavedAgentScheduleWrite(agentName, scheduleId, true),
      finishAgentWrite: peers.finishSavedAgentScheduleWrite,
      created: announceEngineScheduleCreated,
      transition: engineScheduleTransition,
      updated: recordScheduleUpdated,
      occurrences: peers.engineScheduleOccurrences,
    };
  }

  /**
   * COR-3185 — whether a pending transition of a schedule the engine runs is to be recorded now:
   * `true` once the engine applied it, `false` when the engine never will, so its record is
   * removed, and `undefined` while that is not known, so it stays pending.
   */
  async function engineTransitionReady(
    key: string,
    transition: PendingScheduleTransition,
  ): Promise<boolean | undefined> {
    const { scheduleId, engineRunId } = transition;
    if (engineSchedules?.owns(scheduleId) !== true) return true;
    if (engineTransitionsApplied.has(key)) return true;
    if (engineTransitionsInFlight.has(key)) return undefined;
    return engineRunId === undefined
      ? undefined
      : engineSchedules.transitionApplied(scheduleId, key, engineRunId);
  }

  /**
   * COR-194 — every drain this process runs, chained, so no two overlap: two drains of the same
   * schedule at once could record its transitions out of order, or one twice.
   */
  let scheduleTransitionDrains: Promise<void> = Promise.resolve();

  /**
   * COR-194 — records every schedule transition still pending under `prefix` (every schedule's,
   * or one schedule's for the live drain): one a process committed and did not live to record, one
   * whose record failed after its commit, or one just committed. Each schedule's transitions are
   * recorded in the order they committed, and a failure defers the rest of that schedule's to a
   * later pass, so its history is never written out of order. A record this build cannot read is
   * reported and kept, since a build that can may read it later.
   */
  function recordPendingScheduleTransitions(
    prefix: string = SCHEDULE_TRANSITION_KEY_PREFIX,
  ): Promise<void> {
    const drain = scheduleTransitionDrains.then(() => drainScheduleTransitions(prefix));
    // The chain carries on past a failed drain; the caller still sees the failure.
    scheduleTransitionDrains = drain.catch(() => undefined);
    return drain;
  }

  async function drainScheduleTransitions(prefix: string): Promise<void> {
    const durable = runtime.durable;
    if (!durable) return;
    const pending: Array<[string, Uint8Array]> = [];
    for await (const entry of durable.engine.storage.scan(prefix)) {
      pending.push(entry);
    }
    const deferredSchedules = new Set<string>();
    for (const [key, bytes] of pending) {
      const scheduleSegment = key.slice(SCHEDULE_TRANSITION_KEY_PREFIX.length).split(':')[0];
      if (deferredSchedules.has(scheduleSegment ?? '')) continue;
      const transition = decodeScheduleTransition(bytes);
      if (transition === undefined) {
        deferredSchedules.add(scheduleSegment ?? '');
        diagnose({
          level: 'error',
          scope: 'durable-maintenance',
          message: `[bureau] Left pending schedule transition "${key}" in place: this build cannot read it.`,
        });
        continue;
      }
      try {
        // COR-3185: a transition of a schedule the engine runs is recorded once the engine applied it.
        const ready = await engineTransitionReady(key, transition);
        if (ready === undefined) {
          continue;
        }
        if (!ready) {
          await durable.engine.storage.delete(key);
          continue;
        }
        await recordScheduleTransition(key, transition);
        engineTransitionsApplied.delete(key);
      } catch (error) {
        deferredSchedules.add(scheduleSegment ?? '');
        diagnose({
          level: 'error',
          scope: 'durable-maintenance',
          message: `[bureau] Could not record pending ${transition.kind} for schedule "${transition.scheduleId}"; leaving it and the schedule's later transitions for the next drain: ${serializeUnknownError(error)}`,
          cause: error,
        });
      }
    }
  }

  /**
   * COR-3421 — who asks, copied: an entry point reads it before its first await, so its audit entry
   * and its editor name the same caller, whatever the caller does with its object afterwards.
   */
  function actorNow(actor: ScheduleActor | undefined): ScheduleActor | undefined {
    return actor === undefined ? undefined : pendingActorOf(actor);
  }

  function guardNow(guard: ScheduleRevisionGuard | undefined): ScheduleRevisionGuard | undefined {
    // Always a copy: an actor the caller adds to its own object afterwards is not who asked.
    return guard && { ...guard, ...(guard.actor && { actor: pendingActorOf(guard.actor) }) };
  }

  /** The actor as the pending record keeps it, with no key an absent panel would leave as `undefined`. */
  function pendingActorOf(actor: ScheduleActor): { principal: string; panelUri?: string } {
    return {
      principal: actor.principal,
      ...(actor.panelUri === undefined ? {} : { panelUri: actor.panelUri }),
    };
  }

  /** What Weft's pause, resume, and cancel take for a guard: the revision, or nothing at all. */
  function scheduleTransitionOptions(
    guard: ScheduleRevisionGuard | undefined,
  ): { expectedRevision: number } | undefined {
    return guard?.expectedRevision === undefined
      ? undefined
      : { expectedRevision: guard.expectedRevision };
  }

  async function skipNextSchedule(
    scheduleId: string,
    guard?: ScheduleRevisionGuard,
    occurrence?: number,
  ): Promise<true | undefined> {
    if (!runtime.durable) return undefined;
    refuseWorkflowSchedule(scheduleId);
    await runtime.durable.engine.skipNextScheduleOccurrence(scheduleId, {
      ...scheduleTransitionOptions(guard),
      ...(occurrence === undefined ? {} : { occurrence }),
    });
    return true;
  }

  async function unskipSchedule(
    scheduleId: string,
    occurrence: number,
    guard?: ScheduleRevisionGuard,
  ): Promise<true | undefined> {
    if (!runtime.durable) return undefined;
    refuseWorkflowSchedule(scheduleId);
    const { engine } = runtime.durable;
    const kept = await keepScheduleStarter(
      scheduleId,
      guardNow(guard),
      ({ skippedOccurrences: skipped }) => Array.isArray(skipped) && skipped.includes(occurrence),
    );
    await engine.unskipScheduleOccurrence(scheduleId, {
      ...scheduleTransitionOptions(kept),
      occurrence,
    });
    return true;
  }

  /**
   * Records on the schedule how a resume or an unskip that `applies` to it is made, when `guard`
   * says a person does not make it and the schedule does not say so yet, and answers the guard for
   * the transition that follows. It is written first, so no run starts between the two without it: a
   * transition then refused leaves a schedule whose runs ask, never one whose runs do not. Its
   * cadence, its status and its skips stay as they are.
   */
  async function keepScheduleStarter(
    scheduleId: string,
    guard: ScheduleRevisionGuard | undefined,
    applies: (state: StoredScheduleState) => boolean,
  ): Promise<ScheduleRevisionGuard | undefined> {
    const engine = runtime.durable?.engine;
    const startedBy = guard?.startedBy;
    if (engine === undefined || startedBy === undefined) return guard;
    const state = await storedScheduleState(engine, scheduleId);
    if (state === undefined || typeof state.revision !== 'number' || !applies(state)) return guard;
    if (scheduleStarterOf(state) !== undefined) return guard;
    const workflowOwner = workflowScheduleOwnerOf(state);
    const agentInput = workflowOwner === undefined ? storedAgentInputOf(state) : undefined;
    const kept =
      workflowOwner !== undefined
        ? { metadata: workflowScheduleMetadata(workflowOwner, startedBy) }
        : agentInput !== undefined
          ? { input: { ...agentInput, startedBy } }
          : undefined;
    const { cronExpression, intervalMs } = state;
    const cadence =
      typeof cronExpression === 'string'
        ? { cron: cronExpression }
        : typeof intervalMs === 'number'
          ? { every: intervalMs }
          : undefined;
    if (kept === undefined || cadence === undefined) return guard;
    const expectedRevision = guard?.expectedRevision ?? state.revision;
    await scheduleEditors.edited(
      scheduleId,
      undefined,
      () => updateEngineSchedule(engine, scheduleId, cadence, { ...kept, expectedRevision }),
      true,
    );
    return { ...guard, expectedRevision: expectedRevision + 1 };
  }

  async function runScheduleNow(
    scheduleId: string,
    pressed: {
      readonly actor?: ScheduleActor | undefined;
      readonly startedBy?: RunStarter | undefined;
    } = {},
  ): Promise<import('@lostgradient/weft').ScheduleTriggerResult | undefined> {
    const { startedBy } = pressed;
    const engine = runtime.durable?.engine;
    if (engine === undefined) return undefined;
    refuseWorkflowSchedule(scheduleId);
    await refuseUnstartableWorkflowSchedule(scheduleId);
    await refuseUnusableScheduleChat(scheduleId);
    // The tag is written with the run, so the run says how it began from the moment it exists.
    const press = () =>
      engine.triggerSchedule(
        scheduleId,
        startedBy === undefined ? undefined : { tags: [runStarterTag(startedBy)] },
      );
    const principal = pressed.actor?.principal;
    if (principal === undefined) return press();
    // COR-3235 — whoever asked is on the run's record before it goes, or with it while queued.
    return notingPressedRun((runId) => {
      const who = core.runContributors.changeContribution(principal, runId);
      void core.runContributors.begin(runId, who);
    }, press);
  }

  /**
   * COR-2546: a schedule a caller made for a workflow that can no longer be started (its file was
   * deleted or paused, its code type is unregistered) is answered as a schedule that does not
   * exist, and starts nothing: the answer `bureau.workflows.start` gives for that workflow. A
   * cadence fire is held off by the workflow runtime, which holds such a schedule paused.
   */
  async function refuseUnstartableWorkflowSchedule(scheduleId: string): Promise<void> {
    const snapshot = await runtime.durable?.engine.getSchedule(scheduleId);
    if (
      snapshot !== null &&
      snapshot !== undefined &&
      workflowScheduleOwnerOf(snapshot) !== undefined &&
      startableWorkflowKind(bureauNameOf(snapshot.workflowType)) === undefined
    ) {
      throw new BureauError(`Schedule "${scheduleId}" does not exist`, 'NOT_FOUND');
    }
  }

  async function listScheduleMissed(
    scheduleId: string,
    read?: { readonly limit?: number | undefined },
  ): Promise<import('@lostgradient/weft').ScheduleMissedFire[] | null | undefined> {
    if (!runtime.durable) return undefined;
    return runtime.durable.engine.listScheduleMissedFires(
      scheduleId,
      read?.limit === undefined ? undefined : { limit: read.limit },
    );
  }

  /** Which target of a schedule `update` changes: the agent's run or the workflow. Refuses both at once. */
  function changesOf(update: DurableScheduleUpdate): {
    readonly changesRun: boolean;
    readonly changesTarget: boolean;
  } {
    if (update.overlap !== undefined && update.overlap !== 'skip' && update.overlap !== 'allow') {
      throw new BureauError(
        `overlap policy '${String(update.overlap)}' is not supported by Bureau; only 'skip' and 'allow' are offered`,
        'BAD_REQUEST',
      );
    }
    if (update.continueChat === true && update.sessionId !== undefined) {
      throw new BureauError('"continueChat" and "sessionId" cannot both be given', 'BAD_REQUEST');
    }
    const changesRun =
      update.agentName !== undefined ||
      update.input !== undefined ||
      update.sessionId !== undefined ||
      update.continueChat === true;
    // COR-2546: the workflow a schedule starts is its own target, apart from the agent it runs.
    if (update.workflowType !== undefined && update.agentName !== undefined) {
      throw new BureauError('"agentName" and "workflowType" cannot both be given', 'BAD_REQUEST');
    }
    const changesTarget = update.workflowType !== undefined || update.workflowInput !== undefined;
    if (changesTarget && changesRun) {
      throw new BureauError(
        '"workflowType" and "workflowInput" cannot be given with "agentName", "input", "sessionId" or "continueChat"',
        'BAD_REQUEST',
      );
    }
    return { changesRun, changesTarget };
  }

  async function updateSchedule(
    scheduleId: string,
    update: DurableScheduleUpdate,
    guard?: ScheduleRevisionGuard,
    allowRetainedSessionAgentMismatch = false,
  ): Promise<true | undefined> {
    if (!runtime.durable) return undefined;
    refuseWorkflowSchedule(scheduleId);
    // The caller owns `update`, and a `workflowInput` in it is any JSON value: read it as it was
    // given, not as it is after the first await.
    update = structuredClone(update);
    // Who asks is read with it, before the first await, for the audit entry written after the commit.
    const actor = actorNow(guard?.actor);
    const givenStarter = guard?.startedBy;
    const editor = editorOfActor(actor?.principal);
    const engine = runtime.durable.engine;
    const { changesRun, changesTarget } = changesOf(update);
    // The stored state is read for what an edit of the run needs (its input, the overlap and the
    // revision it was written at), for the check that a recurring session is never combined with
    // overlapping fires, and for how its runs began when this edit may change that.
    const bytes =
      changesRun || changesTarget || update.overlap === 'allow' || givenStarter !== undefined
        ? await engine.storage.get(KEYS.schedule(scheduleId))
        : null;
    const stored: unknown = bytes ? decode(bytes) : undefined;
    const storedRecord =
      typeof stored === 'object' && stored !== null
        ? (stored as {
            input?: unknown;
            overlap?: unknown;
            revision?: unknown;
            workflowType?: unknown;
            metadata?: unknown;
          })
        : undefined;
    // The kind comes from the type the schedule runs and its metadata, never from the shape of its
    // input, which a code workflow's caller controls.
    const storedWorkflowOwner =
      storedRecord === undefined ? undefined : workflowScheduleOwnerOf(storedRecord);
    const storedAgentInput =
      storedRecord === undefined || storedWorkflowOwner !== undefined
        ? undefined
        : storedAgentInputOf(storedRecord);
    // How the later runs begin: what the schedule already says stays, whoever edits it.
    const storedStarter = storedRecord === undefined ? undefined : scheduleStarterOf(storedRecord);
    const startedBy = storedStarter ?? givenStarter;
    const marks = startedBy !== storedStarter;
    // A schedule that runs a workflow is changed to run an agent by naming the agent and its text.
    const switchesToAgent = storedWorkflowOwner !== undefined && update.agentName !== undefined;
    if (storedWorkflowOwner !== undefined && changesRun && !switchesToAgent) {
      throw new BureauError(
        `Schedule "${scheduleId}" runs a workflow: name "agentName" with "input" to change it to run an agent`,
        'BAD_REQUEST',
      );
    }
    if (switchesToAgent && update.input === undefined) {
      throw new BureauError(
        '"input" is required when a schedule that runs a workflow is changed to run an agent',
        'BAD_REQUEST',
      );
    }
    const storedInput: ScheduledAgentRunInput | undefined = switchesToAgent
      ? {
          agentName: update.agentName!,
          input: update.input!,
          scheduleId,
          principal: storedWorkflowOwner,
        }
      : storedAgentInput;
    if (changesRun && storedInput === undefined) {
      throw new BureauError(`Schedule "${scheduleId}" does not exist`, 'NOT_FOUND');
    }
    const nextOverlap = update.overlap ?? storedRecord?.overlap;
    // A chat Bureau names itself is unguessable and not yet made (see `createSchedule`).
    const allocatedChat =
      update.continueChat === true ? runtimeServices.identifiers.next('session') : undefined;
    // An update that moves the schedule onto a workflow leaves the agent's chat behind: the chat
    // checks below judge only a schedule that runs an agent when the update is done.
    const nextSession = changesTarget
      ? undefined
      : (allocatedChat ??
        (update.sessionId === undefined
          ? storedInput?.sessionId
          : (update.sessionId ?? undefined)));
    if (update.sessionId !== undefined && update.sessionId !== null) {
      const sessionId = update.sessionId.trim();
      rejectReservedIdentifier('"sessionId"', sessionId);
      if (unopenableNewSessionIdentifierReason('"sessionId"', sessionId)) {
        const held = await runtime.sessionStore?.load(sessionId);
        rejectUnopenableNewSessionIdentifier('"sessionId"', sessionId, held !== undefined);
      }
      // `changesRun` is true here, so the stored input was read and its principal is the owner.
      await refuseScheduleSessionOfAnotherOwner(sessionId, ownerOrLocal(storedInput?.principal));
    }
    // COR-323: a fire runs as its named agent and refuses a chat another agent began, so an
    // update that would leave the schedule's agent and its chat apart is refused now, not as an
    // `unavailable` at every fire after it.
    const nextAgent = update.agentName ?? storedInput?.agentName;
    const retainedSessionAgentName: unknown =
      storedInput !== undefined && Object.hasOwn(storedInput, 'renamedSessionAgentName')
        ? Reflect.get(storedInput, 'renamedSessionAgentName')
        : undefined;
    const keepsRetainedSessionAuthorization =
      !allowRetainedSessionAgentMismatch &&
      nextAgent === storedInput?.agentName &&
      nextSession === storedInput?.sessionId;
    if (allocatedChat === undefined && nextSession !== undefined && nextAgent !== undefined) {
      const held = await runtime.sessionStore?.load(nextSession);
      if (
        held !== undefined &&
        held.agentName !== nextAgent &&
        !allowRetainedSessionAgentMismatch &&
        (!keepsRetainedSessionAuthorization || retainedSessionAgentName !== held.agentName)
      ) {
        throw new BureauError(
          `Schedule "${scheduleId}" would run agent "${nextAgent}" in a chat that belongs to agent "${held.agentName}". Start a new chat with the change, or keep the agent.`,
          'BAD_REQUEST',
        );
      }
    }
    if (nextOverlap === 'allow' && nextSession !== undefined) {
      // A recurring session is sequential: overlapping fires would interleave its turns, which is
      // why creating such a schedule refuses `allow` too.
      throw new BureauError(
        "overlap 'allow' is incompatible with a recurring session (fires must serialize)",
        'BAD_REQUEST',
      );
    }
    if (
      update.agentName !== undefined &&
      (core.agentCatalog.find(update.agentName) === undefined ||
        // COR-3235: the schedule's owner, not whoever changes it: its fires run for them.
        (await core.isAgentWithheld?.(
          storedInput?.principal ?? storedWorkflowOwner,
          update.agentName,
        )) === true)
    ) {
      throw new UnknownScheduleAgentError(
        update.agentName,
        await core.workerRefusalOf(storedInput?.principal ?? storedWorkflowOwner, update.agentName),
      );
    }
    if (update.input !== undefined && update.input.trim() === '') {
      throw new BureauError('"input" must be a non-empty string', 'BAD_REQUEST');
    }
    let nextInput: ScheduledAgentRunInput | undefined;
    if ((changesRun || (marks && !changesTarget)) && storedInput !== undefined) {
      const {
        sessionId: _kept,
        renamedSessionAgentName: _renamed,
        ...rest
      } = storedInput as ScheduledAgentRunInput & { readonly renamedSessionAgentName?: unknown };
      const nextRetainedSessionAgentName =
        storedInput.sessionId === undefined
          ? undefined
          : allowRetainedSessionAgentMismatch && update.agentName !== undefined
            ? typeof _renamed === 'string'
              ? _renamed
              : storedInput.agentName
            : nextAgent === storedInput.agentName && nextSession === storedInput.sessionId
              ? typeof _renamed === 'string'
                ? _renamed
                : undefined
              : undefined;
      nextInput = {
        ...rest,
        ...(update.agentName === undefined ? {} : { agentName: update.agentName }),
        ...(update.input === undefined
          ? {}
          : { input: replaceInputText(storedInput.input, update.input) }),
        ...(nextSession === undefined ? {} : { sessionId: nextSession }),
        // Cutover retains the session's original agent across every later identifier change.
        // A public input/cadence edit may keep that exact authorization, but any actual agent or
        // session change drops it and remains subject to the normal ownership checks.
        ...(nextRetainedSessionAgentName === undefined
          ? {}
          : { renamedSessionAgentName: nextRetainedSessionAgentName }),
        ...startedByField(startedBy),
      };
    }
    // Whatever was read decided what this update may do (the input it rebuilds, and whether
    // `overlap` and a recurring chat may be combined), so the write is fenced to the revision that
    // was read when the caller named none: a change made since is refused, not overwritten. An
    // update of the overlap alone is fenced as well, or it could land on a chat another update gave
    // the schedule since, which leaves the combination that is refused above.
    const expectedRevision =
      guard?.expectedRevision ??
      (bytes !== null && typeof storedRecord?.revision === 'number'
        ? storedRecord.revision
        : undefined);
    // One write carries the cadence and the whole change of target (its type, its input and its
    // metadata), fenced by the revision, so a schedule is never left half-way between two targets.
    const targetFields = changesTarget
      ? workflowTargetFields(
          scheduleId,
          update,
          storedRecord,
          storedWorkflowOwner,
          storedAgentInput,
          startedBy,
        )
      : switchesToAgent
        ? { workflowType: AGENT_SCHEDULE_WORKFLOW_TYPE, metadata: {} }
        : marks && storedWorkflowOwner !== undefined
          ? { metadata: workflowScheduleMetadata(storedWorkflowOwner, startedBy) }
          : {};
    // A public retarget must hold the same short admission as creation.  Otherwise a rename can
    // scan this schedule, then reserve the old id while this update writes it back after the scan.
    // The cutover's own fenced rewrite already owns that reservation, so it deliberately bypasses
    // this second admission.
    const admittedAgent =
      update.agentName !== undefined && !allowRetainedSessionAgentMismatch
        ? update.agentName
        : undefined;
    if (admittedAgent !== undefined)
      await peers.beginSavedAgentScheduleWrite(admittedAgent, scheduleId);
    try {
      // COR-3421: the rename cutover's rewrite keeps the editor the schedule had.
      await scheduleEditors.edited(
        scheduleId,
        editor,
        () =>
          updateEngineSchedule(engine, scheduleId, toScheduleSpec(update.spec), {
            ...(update.description === undefined ? {} : { description: update.description }),
            ...(update.overlap === undefined ? {} : { overlap: update.overlap }),
            ...(update.timeZone === undefined ? {} : { timeZone: update.timeZone }),
            ...(nextInput === undefined ? {} : { input: nextInput }),
            ...targetFields,
            ...(expectedRevision === undefined ? {} : { expectedRevision }),
          }),
        allowRetainedSessionAgentMismatch,
      );
    } finally {
      if (admittedAgent !== undefined)
        await peers.finishSavedAgentScheduleWrite(admittedAgent, scheduleId);
    }
    await recordScheduleUpdated(scheduleId, update, actor);
    // COR-3729: a schedule held for its chat goes on once the update gave it another, or none. Its
    // hold outlives the update, so the next maintenance ends one that a stop left here.
    if (changesTarget || (changesRun && !allowRetainedSessionAgentMismatch)) {
      await reviewScheduleChat(scheduleId);
    }
    return true;
  }

  /**
   * COR-3421 — who last edited the schedule. A workflow file's schedule has its workflow's editor,
   * and one the execution engine runs has none this Bureau knows.
   */
  async function editorOfSchedule(
    scheduleId: string,
    firedInput?: unknown,
    /** COR-3422 — the revision a fire was launched from: a later one has another editor. */
    firedRevision?: number,
  ): Promise<DefinitionEditor> {
    const engine = runtime.durable?.engine;
    // Read before the first await: the caller owns it.
    const fired = firedInput === undefined ? undefined : structuredClone(firedInput);
    // A schedule the execution engine runs has no stored state here.
    if (engine === undefined) return UNKNOWN_EDITOR;
    const state = await storedScheduleState(engine, scheduleId);
    if (state === undefined) return UNKNOWN_EDITOR;
    if (firedRevision !== undefined && state.revision !== firedRevision) return UNKNOWN_EDITOR;
    if (
      fired !== undefined &&
      canonicalJson(decidingScheduleInput(state.workflowType, fired)) !==
        canonicalJson(decidingScheduleInput(state.workflowType, state.input))
    ) {
      return UNKNOWN_EDITOR;
    }
    if (core.workflowRuntime !== undefined && parseWorkflowScheduleId(scheduleId) !== undefined) {
      return core.workflowRuntime.editorOfSchedule(scheduleId, state);
    }
    return (await scheduleEditors.read(scheduleId, state)) ?? UNKNOWN_EDITOR;
  }

  /** The saved-agent executor is the only cutover path that may retain its historical chat. */
  async function rewriteRenamedAgentSchedule(
    scheduleId: string,
    update: DurableScheduleUpdate,
    expectedRevision: number,
  ): Promise<true | undefined> {
    return await updateSchedule(scheduleId, update, { expectedRevision }, true);
  }

  /**
   * COR-2545 — the audit entry of a committed update: which schedule, which fields the caller named,
   * who asked, and the panel they asked through. Weft's update takes no additional write, so this
   * follows the commit, and a failure to record is diagnosed and never a failure of the update,
   * which committed.
   */
  async function recordScheduleUpdated(
    scheduleId: string,
    update: DurableScheduleUpdate,
    actor: ScheduleActor | undefined,
  ): Promise<void> {
    // Comma-joined, as an agent write names its changed keys: the audit projection keeps scalars.
    const changedKeys = Object.entries(update)
      .filter(([, value]) => value !== undefined)
      .map(([name]) => name)
      .toSorted()
      .join(',');
    try {
      await core.auditTrailInstance?.record({
        runId: `${AUDIT_SCHEDULE_OWNER_PREFIX}${scheduleId}`,
        type: 'schedule.updated',
        detail: {
          scheduleId,
          changedKeys,
          ...(actor?.panelUri === undefined ? {} : { panelUri: actor.panelUri }),
        },
        ...(actor === undefined ? {} : { principal: actor.principal }),
      });
    } catch (error) {
      diagnose({
        level: 'error',
        scope: 'durable-maintenance',
        message: `[bureau] Could not record the update of schedule "${scheduleId}" in the audit trail: ${serializeUnknownError(error)}`,
        cause: error,
      });
    }
  }

  /**
   * COR-2546 — the Weft options that move a schedule to the workflow `update` names, or that change
   * the input of the workflow it already runs. The owner is the schedule's own: the one in its
   * metadata, or the principal of the agent input it replaces. Without `workflowInput`, a different
   * workflow starts with a `null` input, and the same one keeps the input it has.
   */
  function workflowTargetFields(
    scheduleId: string,
    update: DurableScheduleUpdate,
    storedRecord: { workflowType?: unknown } | undefined,
    storedWorkflowOwner: string | undefined,
    storedAgentInput: ScheduledAgentRunInput | undefined,
    startedBy: RunStarter | undefined,
  ): { workflowType?: string; input?: unknown; metadata?: Record<string, unknown> } {
    if (workspace !== undefined) {
      throw new BureauError('A workspace Bureau does not schedule workflows', 'CONFLICT');
    }
    const owner =
      storedWorkflowOwner ??
      (storedAgentInput === undefined ? undefined : ownerOrLocal(storedAgentInput.principal));
    if (owner === undefined || typeof storedRecord?.workflowType !== 'string') {
      throw new BureauError(`Schedule "${scheduleId}" does not exist`, 'NOT_FOUND');
    }
    if (update.workflowType === undefined && storedWorkflowOwner === undefined) {
      throw new BureauError(
        `Schedule "${scheduleId}" runs an agent: name "workflowType" to change it to run a workflow`,
        'BAD_REQUEST',
      );
    }
    const identifier = update.workflowType ?? bureauNameOf(storedRecord.workflowType);
    const changesWorkflow =
      storedWorkflowOwner === undefined || identifier !== bureauNameOf(storedRecord.workflowType);
    const workflowInput: unknown =
      update.workflowInput === undefined
        ? changesWorkflow
          ? null
          : undefined
        : update.workflowInput;
    const kind = assertWorkflowTarget(identifier, workflowInput);
    return {
      ...(changesWorkflow ? { workflowType: weftNameOf(identifier) } : {}),
      ...(workflowInput === undefined
        ? {}
        : { input: scheduledWorkflowInput(kind, scheduleId, workflowInput) }),
      ...(storedWorkflowOwner === undefined || startedBy !== undefined
        ? { metadata: workflowScheduleMetadata(owner, startedBy) }
        : {}),
    };
  }

  return {
    createSchedule,
    createWorkflowSchedule,
    recordScheduleTick,
    getSchedule,
    listSchedules,
    reassignSchedule,
    pauseInvalidSchedule,
    pauseInvalidSchedules,
    scheduleChatRefused,
    scheduleChatChanged,
    pauseSchedule,
    pauseScheduleOfHold,
    resumeSchedule,
    cancelSchedule,
    recordPendingScheduleTransitions,
    skipNextSchedule,
    unskipSchedule,
    runScheduleNow,
    listScheduleMissed,
    updateSchedule,
    rewriteRenamedAgentSchedule,
    editorOfSchedule,
    engineScheduleRecords,
  };
}
