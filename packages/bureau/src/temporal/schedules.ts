/**
 * COR-3185: `bureau.schedules` for an agent schedule run on Temporal.
 *
 * A schedule is a controller Workflow (`bureauScheduleController`) whose state is the schedule's
 * record, Weft's own `ScheduleState`: Bureau keeps no index. Its Workflow ID is the schedule's ID,
 * under a prefix derived from the Bureau's scope, so a listing of one Bureau's schedules is one
 * visibility query. The controller keeps its record in its memo as it changes, so every read
 * describes the Workflow and needs no Worker; every change is an Update the controller applies
 * with Weft's own schedule code, and its refusals are raised here as Weft raises them.
 *
 * @module temporal/schedules
 */

import { createHash, randomUUID } from 'node:crypto';

import { isSessionInputPayload, reservedIdentifierReason } from '@lostgradient/operative';
import {
  type ScheduleFilter,
  ScheduleOccurrenceNotNextError,
  ScheduleSkipChangedError,
  ScheduleStaleRevisionError,
  coerceExpectedScheduleRevision,
  coerceScheduleOccurrence,
  matchesScheduleFilter,
  normalizeScheduleFilter,
} from '@lostgradient/weft';
import {
  type Client,
  type WorkflowExecutionInfo,
  type WorkflowHandle,
  isGrpcDeadlineError,
  WorkflowExecutionAlreadyStartedError,
  WorkflowNotFoundError,
  WorkflowUpdateFailedError,
} from '@temporalio/client';

import { BureauError, UnknownScheduleAgentError, toBadRequest } from '../bureau-errors';
import type { DurableScheduleDefinition, DurableScheduleUpdate } from '../bureau-types/schedules';
import { canonicalJson } from '../canonical-json';
import { ownerFromPrincipal, ownerOrLocal } from '../owner-of-record';
import { rejectReservedIdentifier, replaceInputText } from '../run-request-validation';
import { type ScheduleChatCause, ScheduleChatUnavailableError } from '../schedule-chat';
import { scheduleInputPreview } from '../schedule-input-preview';
import { isAdmittedScheduleRename } from '../schedule-rename-capability';
import { serializeUnknownError } from '../serialization';
import type { AgentExecutionSchedules } from '../weft-execution-driver';
import type { TemporalAgentDefinition } from './contract';
import {
  type ScheduleCommand,
  type ScheduleCommandOutcome,
  type ScheduleControllerIdentity,
  type ScheduleControllerStart,
  type ScheduleOccurrenceRecord,
  type ScheduleRecord,
  type TemporalScheduledRun,
  scheduleCommandUpdate,
  scheduleControllerWorkflowName,
  scheduleRefusalWorkflowName,
  scheduleRefusalMemoKey,
  scheduleMemoKey,
  scheduleRecordMemoKey,
} from './schedule-contract';
import { createScheduleRecord, missedFiresOf, scheduleSummaryOf } from './schedule-record';

/** A schedule ID this driver mints: its Bureau's prefix and an owner-bound command digest. */
const schedulePattern = /^bureau-recurring-[0-9a-f]{64}-[0-9a-f]{32}$/;

function digest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

/** What the driver knows of a context a schedule names. */
interface ScheduledContext {
  readonly principal: string;
  readonly agentName: string | undefined;
  readonly archived: boolean;
}

export interface TemporalSchedulesOptions {
  readonly scope: string;
  readonly client: Pick<Client, 'workflow'>;
  readonly taskQueue: string;
  /** The agent's pinned definition, as the driver resolves it for a start. */
  readonly definitionOf: (agentName: string) => Promise<TemporalAgentDefinition | undefined>;
  /** The Temporal context `contextId`, or `undefined` when this Bureau holds no such context. */
  readonly context: (contextId: string) => Promise<ScheduledContext | undefined>;
  /** The owner of the Temporal context `contextId` when it was deleted, or `undefined`. */
  readonly deletedContextOwner: (contextId: string) => Promise<string | undefined>;
  /** The poll interval Weft's late limit is read from (`schedulerPollIntervalMs`). */
  readonly pollIntervalMilliseconds: number;
  /** The session ID of the chat a schedule's first Run makes under `chatCommandId`. */
  readonly chatSessionOf: (principal: string, chatCommandId: string) => string;
  /** How long a listing, or a question a controller may not answer, waits for Temporal. */
  readonly readTimeoutMilliseconds?: number | undefined;
  /** Takes the Bureau's recorder of occurrences, which the Workers reach. */
  readonly attach: (record: (occurrence: ScheduleOccurrenceRecord) => Promise<void>) => void;
}

/** How long a listing waits for Temporal visibility, as a task listing waits. */
const READ_TIMEOUT_MILLISECONDS = 5000;

interface FoundSchedule {
  readonly identity: ScheduleControllerIdentity;
  readonly record: ScheduleRecord;
  readonly handle: WorkflowHandle;
  readonly runId: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function identityOf(value: unknown): ScheduleControllerIdentity | undefined {
  if (!isRecord(value)) return undefined;
  const { version, scope, principal, scheduleId } = value;
  return version === 1 &&
    typeof scope === 'string' &&
    typeof principal === 'string' &&
    typeof scheduleId === 'string'
    ? { version, scope, principal, scheduleId }
    : undefined;
}

function recordOf(value: unknown, scheduleId: string): ScheduleRecord | undefined {
  if (!isRecord(value) || !isRecord(value['schedule'])) return undefined;
  const schedule = value['schedule'];
  return schedule['id'] === scheduleId && isRecord(schedule['input'])
    ? (value as unknown as ScheduleRecord)
    : undefined;
}

/** Weft's refusal of a write to a schedule it does not hold. */
function unknownSchedule(scheduleId: string): Error {
  return new Error(`Schedule "${scheduleId}" not found`);
}

/** Bureau's own refusal of a schedule that does not exist, as its update and cancel raise it. */
function scheduleDoesNotExist(scheduleId: string): BureauError {
  return new BureauError(`Schedule "${scheduleId}" does not exist`, 'NOT_FOUND');
}

/** Whether an applied command changed the schedule, so its change is recorded as on Weft. */
function changedBy(outcome: ScheduleCommandOutcome): boolean {
  return outcome.status === 'applied' && outcome.changed;
}

/** Weft's error for each refusal a controller answers with. */
function raise(scheduleId: string, outcome: ScheduleCommandOutcome): void {
  switch (outcome.status) {
    case 'applied':
      return;
    case 'stale-revision':
      throw new ScheduleStaleRevisionError(scheduleId, outcome.expected, outcome.current);
    case 'not-next':
      throw new ScheduleOccurrenceNotNextError(scheduleId, outcome.occurrence, outcome.next);
    case 'skip-changed':
      throw new ScheduleSkipChangedError(scheduleId, outcome.occurrence);
    case 'refused':
      throw new Error(outcome.message);
  }
}

/** Operative's refusals of a schedule definition, which Bureau answers as `BAD_REQUEST`. */
function checkDefinition(
  overlap: string | undefined,
  input: unknown,
  sessionId: string | undefined,
): void {
  if (overlap !== undefined && overlap !== 'skip' && overlap !== 'allow') {
    toBadRequest(
      `overlap policy '${overlap}' is not supported by Agent Bureau; only 'skip' and 'allow' ` +
        "are exposed ('queue' and 'cancel-running' are intentionally hidden)",
    );
  }
  if (!isSessionInputPayload(input)) {
    toBadRequest(
      'schedule input must be text, or a non-empty list of valid user text and media parts',
    );
  }
  if (sessionId !== undefined && sessionId.trim().length === 0) {
    toBadRequest('schedule session must be a non-empty string');
  }
  if (sessionId !== undefined) {
    const reserved = reservedIdentifierReason('schedule session', sessionId.trim());
    if (reserved !== undefined) toBadRequest(reserved);
  }
  if (sessionId !== undefined && overlap === 'allow') {
    toBadRequest("overlap 'allow' is incompatible with a recurring session (fires must serialize)");
  }
}

export function createTemporalSchedules(
  options: TemporalSchedulesOptions,
): AgentExecutionSchedules {
  const { scope, client, taskQueue, definitionOf, context, pollIntervalMilliseconds } = options;
  const { chatSessionOf, readTimeoutMilliseconds = READ_TIMEOUT_MILLISECONDS } = options;
  const workflows = client.workflow;
  const scopePrefix = `bureau-recurring-${digest([scope])}-`;
  const owns = (scheduleId: string) =>
    typeof scheduleId === 'string' && schedulePattern.test(scheduleId);

  /** `call` under a client deadline of `readTimeoutMilliseconds` from now. */
  const withinDeadline = <R>(call: () => Promise<R>): Promise<R> =>
    workflows.withDeadline(Date.now() + readTimeoutMilliseconds, call);

  /** A controller of this Bureau, as a description or a listing reports it, or `undefined`. */
  function scheduleOf(
    info: Pick<WorkflowExecutionInfo, 'type' | 'memo'>,
    scheduleId: string,
  ): { identity: ScheduleControllerIdentity; record: ScheduleRecord } | undefined {
    if (info.type !== scheduleControllerWorkflowName) return undefined;
    const identity = identityOf(info.memo?.[scheduleMemoKey]);
    const record = recordOf(info.memo?.[scheduleRecordMemoKey], scheduleId);
    return identity?.scope === scope && identity.scheduleId === scheduleId && record !== undefined
      ? { identity, record }
      : undefined;
  }

  /**
   * The schedule `scheduleId` of this Bureau, read from its controller's memo. The controller
   * clears its current Run once it sees the Run end, as Weft clears it.
   */
  async function find(scheduleId: string): Promise<FoundSchedule | undefined> {
    if (!owns(scheduleId) || !scheduleId.startsWith(scopePrefix)) return undefined;
    const handle = workflows.getHandle(scheduleId);
    let description;
    try {
      description = await handle.describe();
    } catch (error) {
      if (error instanceof WorkflowNotFoundError) return undefined;
      throw error;
    }
    const found = scheduleOf(description, scheduleId);
    return found === undefined ? undefined : { ...found, handle, runId: description.runId };
  }

  /** A new chat's command, under which the schedule's first Run makes the chat. */
  function newChat(scheduleId: string, owner: string) {
    const chatCommandId = `schedule/${scheduleId}/chat/${randomUUID()}`;
    return { chatCommandId, sessionId: chatSessionOf(owner, chatCommandId) };
  }

  async function command(
    found: FoundSchedule,
    sent: ScheduleCommand,
  ): Promise<ScheduleCommandOutcome> {
    try {
      return await found.handle.executeUpdate<ScheduleCommandOutcome, [ScheduleCommand]>(
        scheduleCommandUpdate,
        {
          args: [sent],
          ...('transitionKey' in sent && sent.transitionKey !== undefined
            ? { updateId: sent.transitionKey }
            : {}),
        },
      );
    } catch (error) {
      // A controller that no longer runs holds no schedule to change.
      if (error instanceof WorkflowNotFoundError || error instanceof WorkflowUpdateFailedError) {
        throw unknownSchedule(found.identity.scheduleId);
      }
      throw error;
    }
  }

  /** Applies `sent` to the schedule, raising Weft's error for a refusal. */
  async function apply(scheduleId: string, sent: ScheduleCommand): Promise<ScheduleCommandOutcome> {
    const found = await find(scheduleId);
    if (found === undefined) throw unknownSchedule(scheduleId);
    const targetRunId = 'targetRunId' in sent ? sent.targetRunId : undefined;
    const target =
      targetRunId === undefined
        ? found
        : {
            ...found,
            handle: workflows.getHandle(scheduleId, targetRunId, { followRuns: false }),
          };
    const outcome = await command(target, sent);
    raise(scheduleId, outcome);
    return outcome;
  }

  /**
   * A session a schedule continues, which on Temporal must be a context its owner holds: a
   * Temporal context cannot be made under a name the caller chose, so one that does not exist, or
   * is another owner's, is answered as not found, as a workspace Bureau answers it on Weft.
   */
  async function contextFor(sessionId: string, owner: string): Promise<ScheduledContext> {
    const held = await context(sessionId);
    if (held === undefined || held.principal !== owner) {
      throw new BureauError(`Session "${sessionId}" not found`, 'NOT_FOUND');
    }
    return held;
  }

  /**
   * Why a Run now of the schedule can't go on in its chat (COR-3729), as a Weft-backed Bureau
   * decides it, or `undefined`. A Temporal context is never made under a name a schedule gives, so
   * one that isn't there is not found.
   */
  async function chatCauseOf({
    identity,
    record,
  }: FoundSchedule): Promise<ScheduleChatCause | undefined> {
    const { sessionId, agentName, renamedSessionAgentName } = record.schedule.input;
    if (sessionId === undefined || record.schedule.status === 'cancelled') return undefined;
    const held = await context(sessionId);
    if (held === undefined) {
      return (await options.deletedContextOwner(sessionId)) === identity.principal
        ? 'chat-deleted'
        : 'chat-not-found';
    }
    if (held.principal !== identity.principal) return 'chat-not-found';
    if (held.archived) return 'chat-archived';
    return held.agentName === undefined ||
      held.agentName === agentName ||
      held.agentName === renamedSessionAgentName
      ? undefined
      : 'chat-of-another-agent';
  }

  async function pinned(agentName: string): Promise<TemporalAgentDefinition> {
    const definition = await definitionOf(agentName);
    if (definition === undefined) throw new UnknownScheduleAgentError(agentName);
    return definition;
  }

  return {
    owns,
    async sealMissingForRename(scheduleId, admission) {
      if (
        !isAdmittedScheduleRename(admission) ||
        !owns(scheduleId) ||
        !scheduleId.startsWith(scopePrefix)
      ) {
        throw new BureauError('Invalid schedule cutover admission.', 'CONFLICT');
      }
      const refusal = { version: 1, scope, scheduleId };
      try {
        await withinDeadline(() =>
          workflows.start(scheduleRefusalWorkflowName, {
            workflowId: scheduleId,
            taskQueue,
            args: [],
            memo: { [scheduleRefusalMemoKey]: refusal },
            workflowIdReusePolicy: 'REJECT_DUPLICATE',
          }),
        );
        return 'sealed';
      } catch (error) {
        if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
      }
      const description = await withinDeadline(() => workflows.getHandle(scheduleId).describe());
      const stored = description.memo?.[scheduleRefusalMemoKey];
      if (
        description.type === scheduleRefusalWorkflowName &&
        description.status.name === 'RUNNING' &&
        isRecord(stored) &&
        stored['version'] === 1 &&
        stored['scope'] === scope &&
        stored['scheduleId'] === scheduleId
      ) {
        return 'sealed';
      }
      if (scheduleOf(description, scheduleId) !== undefined) return 'controller';
      throw new BureauError(
        `Schedule "${scheduleId}" has an invalid cutover occupant.`,
        'CONFLICT',
      );
    },
    async owner(scheduleId) {
      const found = await find(scheduleId);
      return found === undefined ? undefined : ownerOrLocal(found.identity.principal);
    },
    async create(requested, _options, beforeStart) {
      const definition: DurableScheduleDefinition = structuredClone(requested);
      if (definition.continueChat === true && definition.sessionId !== undefined) {
        throw new BureauError('"continueChat" and "sessionId" cannot both be given', 'BAD_REQUEST');
      }
      // Checked in the order a Weft-backed Bureau checks them, so a definition with several
      // faults is refused for the same one.
      if (definition.sessionId !== undefined) {
        rejectReservedIdentifier('"sessionId"', definition.sessionId.trim());
      }
      const owner = ownerFromPrincipal(definition.principal, toBadRequest);
      const sessionId = definition.sessionId?.trim();
      if (sessionId !== undefined && sessionId.length > 0) await contextFor(sessionId, owner);
      const agentDefinition = await pinned(definition.agentName);
      checkDefinition(definition.overlap, definition.input, definition.sessionId);
      if (definition.continueChat === true && definition.overlap === 'allow') {
        toBadRequest(
          "overlap 'allow' is incompatible with a recurring session (fires must serialize)",
        );
      }
      const createCommand = randomUUID();
      const scheduleId = `${scopePrefix}${digest([owner, createCommand]).slice(0, 32)}`;
      // A chat the schedule makes is named now, as Weft names it, and made by the first Run.
      const chat = definition.continueChat === true ? newChat(scheduleId, owner) : undefined;
      const run: TemporalScheduledRun = {
        agentName: definition.agentName,
        input: definition.input,
        scheduleId,
        principal: owner,
        ...(sessionId === undefined ? {} : { sessionId }),
        ...(chat === undefined
          ? {}
          : { continueChat: true as const, chatCommandId: chat.chatCommandId }),
        definition: agentDefinition,
      };
      const record = createScheduleRecord({
        scheduleId,
        spec: definition.spec,
        description: definition.description,
        overlap: definition.overlap,
        timeZone: definition.timeZone,
        run,
        now: Date.now(),
        pollIntervalMilliseconds,
        taskQueue,
      });
      const identity: ScheduleControllerIdentity = {
        version: 1,
        scope,
        principal: owner,
        scheduleId,
      };
      const start: ScheduleControllerStart = { identity, record };
      await beforeStart?.(scheduleId);
      await workflows.start(scheduleControllerWorkflowName, {
        workflowId: scheduleId,
        taskQueue,
        args: [start],
        memo: { [scheduleMemoKey]: identity, [scheduleRecordMemoKey]: record },
        workflowIdReusePolicy: 'REJECT_DUPLICATE',
      });
      return {
        summary: scheduleSummaryOf(record),
        ...(chat === undefined ? {} : { sessionId: chat.sessionId }),
      };
    },
    async get(scheduleId) {
      const found = await find(scheduleId);
      return found === undefined ? null : scheduleSummaryOf(found.record);
    },
    /**
     * Every schedule of this Bureau the filter matches, from one visibility read of its
     * controllers' memos, under the deadline a task listing reads under: a read that does not
     * finish fails `STORAGE_UNAVAILABLE`, as a task listing's does, never answering part of it.
     */
    async list(filter?: ScheduleFilter) {
      const normalized = normalizeScheduleFilter(filter);
      const query = `WorkflowType = '${scheduleControllerWorkflowName}' AND WorkflowId STARTS_WITH '${scopePrefix}'`;
      // A controller continued as new is listed once for each of its runs: its latest is its own.
      const latest = new Map<string, WorkflowExecutionInfo>();
      try {
        await withinDeadline(async () => {
          for await (const info of workflows.list({ query })) {
            const seen = latest.get(info.workflowId);
            if (seen === undefined || seen.startTime.getTime() <= info.startTime.getTime()) {
              latest.set(info.workflowId, info);
            }
          }
        });
      } catch (error) {
        const failure = new BureauError(
          isGrpcDeadlineError(error)
            ? 'Temporal visibility did not list the schedules in time; list them again'
            : `Temporal visibility could not list the schedules: ${serializeUnknownError(error)}`,
          'STORAGE_UNAVAILABLE',
        );
        failure.cause = error;
        throw failure;
      }
      return [...latest].flatMap(([scheduleId, info]) => {
        const found = scheduleOf(info, scheduleId);
        return found !== undefined && matchesScheduleFilter(found.record.schedule, normalized)
          ? [scheduleSummaryOf(found.record)]
          : [];
      });
    },
    async pause(scheduleId, guard, transitionKey, targetRunId) {
      const expectedRevision = coerceExpectedScheduleRevision(guard?.expectedRevision);
      return changedBy(
        await apply(scheduleId, { kind: 'pause', expectedRevision, transitionKey, targetRunId }),
      );
    },
    async resume(scheduleId, guard, transitionKey, targetRunId) {
      const expectedRevision = coerceExpectedScheduleRevision(guard?.expectedRevision);
      return changedBy(
        await apply(scheduleId, { kind: 'resume', expectedRevision, transitionKey, targetRunId }),
      );
    },
    async transitionTarget(scheduleId) {
      const found = await withinDeadline(() => find(scheduleId));
      if (found === undefined) throw unknownSchedule(scheduleId);
      return found.runId;
    },
    async transitionApplied(scheduleId, transitionKey, targetRunId) {
      try {
        const handle = workflows.getHandle(scheduleId, targetRunId, { followRuns: false });
        const history = await withinDeadline(() => handle.fetchHistory());
        const events = history.events ?? [];
        const completed = events.some(
          (event) =>
            event.workflowExecutionUpdateCompletedEventAttributes?.meta?.updateId === transitionKey,
        );
        if (completed) {
          const outcome = await withinDeadline(() =>
            handle
              .getUpdateHandle<ScheduleCommandOutcome>(transitionKey, {
                workflowRunId: targetRunId,
              })
              .result(),
          );
          return outcome.status === 'applied' ? outcome.changed : false;
        }
        const accepted = events.some(
          (event) =>
            event.workflowExecutionUpdateAcceptedEventAttributes?.protocolInstanceId ===
            transitionKey,
        );
        if (accepted) return undefined;
        const description = await withinDeadline(() => handle.describe());
        if (description.status.name === 'RUNNING') return undefined;
        const closedHistory = await withinDeadline(() => handle.fetchHistory());
        const closedEvents = closedHistory.events ?? [];
        if (
          closedEvents.some(
            (event) =>
              event.workflowExecutionUpdateAcceptedEventAttributes?.protocolInstanceId ===
                transitionKey ||
              event.workflowExecutionUpdateCompletedEventAttributes?.meta?.updateId ===
                transitionKey,
          )
        )
          return undefined;
        return false;
      } catch {
        return undefined;
      }
    },
    attach: options.attach,
    async cancel(scheduleId, guard, transitionKey, targetRunId) {
      const expectedRevision = coerceExpectedScheduleRevision(guard?.expectedRevision);
      if (guard?.dryRun === true) {
        const found = await find(scheduleId);
        if (found === undefined) throw scheduleDoesNotExist(scheduleId);
        const current = found.record.schedule.revision;
        if (expectedRevision !== undefined && expectedRevision !== current) {
          throw new ScheduleStaleRevisionError(scheduleId, expectedRevision, current);
        }
        return false;
      }
      return changedBy(
        await apply(scheduleId, { kind: 'cancel', expectedRevision, transitionKey, targetRunId }),
      );
    },
    async update(scheduleId, requested, guard, internal) {
      if (internal?.renameFrom !== undefined && !isAdmittedScheduleRename(internal)) {
        throw new BureauError('The scheduled agent cutover is not authorized.', 'BAD_REQUEST');
      }
      const change: DurableScheduleUpdate = structuredClone(requested);
      if (change.overlap !== undefined && change.overlap !== 'skip' && change.overlap !== 'allow') {
        throw new BureauError(
          `overlap policy '${String(change.overlap)}' is not supported by Bureau; only 'skip' and 'allow' are offered`,
          'BAD_REQUEST',
        );
      }
      if (change.continueChat === true && change.sessionId !== undefined) {
        throw new BureauError('"continueChat" and "sessionId" cannot both be given', 'BAD_REQUEST');
      }
      if (change.workflowType !== undefined || change.workflowInput !== undefined) {
        throw new BureauError(
          `Schedule "${scheduleId}" runs an agent on the Bureau's execution engine, which starts no workflow.`,
          'UNSUPPORTED_CAPABILITY',
        );
      }
      const guardRevision = coerceExpectedScheduleRevision(guard?.expectedRevision);
      const changesRun =
        change.agentName !== undefined ||
        change.input !== undefined ||
        change.sessionId !== undefined ||
        change.continueChat === true;
      const found = await find(scheduleId);
      if (found === undefined) {
        throw changesRun ? scheduleDoesNotExist(scheduleId) : unknownSchedule(scheduleId);
      }
      const stored = found.record.schedule.input;
      if (internal?.renameFrom !== undefined && stored.agentName !== internal.renameFrom) {
        throw new BureauError(
          'The scheduled agent changed during its identifier cutover.',
          'CONFLICT',
        );
      }
      const owner = found.identity.principal;
      const nextOverlap = change.overlap ?? found.record.schedule.overlap;
      // A chat Bureau names itself is made by the first occurrence after the update.
      const nextSession =
        change.continueChat === true
          ? undefined
          : change.sessionId === undefined
            ? stored.sessionId
            : (change.sessionId?.trim() ?? undefined);
      const continuesNewChat =
        change.continueChat === true ||
        (change.sessionId === undefined && stored.continueChat === true);
      const nextAgent = change.agentName ?? stored.agentName;
      if (change.sessionId !== undefined && change.sessionId !== null) {
        // A reserved ID is refused as Weft refuses it, before any context is looked for.
        rejectReservedIdentifier('"sessionId"', change.sessionId.trim());
        const held = await contextFor(change.sessionId.trim(), owner);
        if (held.agentName !== undefined && held.agentName !== nextAgent) {
          throw new BureauError(
            `Schedule "${scheduleId}" would run agent "${nextAgent}" in a chat that belongs to agent "${held.agentName}". Start a new chat with the change, or keep the agent.`,
            'BAD_REQUEST',
          );
        }
      } else if (
        nextSession !== undefined &&
        change.agentName !== undefined &&
        internal?.renameFrom === undefined
      ) {
        const held = await context(nextSession);
        if (held?.agentName !== undefined && held.agentName !== nextAgent) {
          throw new BureauError(
            `Schedule "${scheduleId}" would run agent "${nextAgent}" in a chat that belongs to agent "${held.agentName}". Start a new chat with the change, or keep the agent.`,
            'BAD_REQUEST',
          );
        }
      }
      if (nextOverlap === 'allow' && (nextSession !== undefined || continuesNewChat)) {
        throw new BureauError(
          "overlap 'allow' is incompatible with a recurring session (fires must serialize)",
          'BAD_REQUEST',
        );
      }
      const definition =
        change.agentName === undefined ? stored.definition : await pinned(change.agentName);
      if (change.input !== undefined && change.input.trim() === '') {
        throw new BureauError('"input" must be a non-empty string', 'BAD_REQUEST');
      }
      const {
        sessionId: _session,
        continueChat: _chat,
        chatCommandId: storedChat,
        renamedSessionAgentName: retainedAgent,
        ...kept
      } = stored;
      // A chat asked for anew is named now, as Weft names it; one not yet made keeps its name.
      const chatCommandId =
        change.continueChat === true
          ? newChat(scheduleId, owner).chatCommandId
          : continuesNewChat
            ? storedChat
            : undefined;
      const run: TemporalScheduledRun | undefined = changesRun
        ? {
            ...kept,
            agentName: nextAgent,
            definition,
            ...(change.input === undefined
              ? {}
              : { input: replaceInputText(stored.input, change.input) }),
            ...(nextSession === undefined ? {} : { sessionId: nextSession }),
            ...(continuesNewChat && nextSession === undefined
              ? { continueChat: true as const, chatCommandId }
              : {}),
            ...((nextSession !== undefined || continuesNewChat) &&
            change.sessionId === undefined &&
            change.continueChat !== true &&
            (internal?.renameFrom !== undefined || nextAgent === stored.agentName) &&
            (retainedAgent !== undefined || internal?.renameFrom !== undefined)
              ? { renamedSessionAgentName: retainedAgent ?? stored.agentName }
              : {}),
          }
        : undefined;
      // What was read decided the update, so the write is fenced to the revision read when the
      // caller named none, as on Weft.
      const fenced = changesRun || change.overlap === 'allow';
      const expectedRevision =
        guardRevision ?? (fenced ? found.record.schedule.revision : undefined);
      await internal?.beforeApply?.();
      const outcome = await command(found, {
        kind: 'update',
        spec: change.spec,
        ...(change.description === undefined ? {} : { description: change.description }),
        ...(change.overlap === undefined ? {} : { overlap: change.overlap }),
        ...(change.timeZone === undefined ? {} : { timeZone: change.timeZone }),
        ...(run === undefined ? {} : { run }),
        ...(expectedRevision === undefined ? {} : { expectedRevision }),
      });
      if (outcome.status !== 'applied') await internal?.onRejected?.();
      raise(scheduleId, outcome);
      return true;
    },
    async skipNext(scheduleId, guard, occurrence) {
      const expectedRevision = coerceExpectedScheduleRevision(guard?.expectedRevision);
      await apply(scheduleId, {
        kind: 'skip',
        occurrence: coerceScheduleOccurrence(occurrence),
        skipIdentity: crypto.randomUUID(),
        expectedRevision,
      });
      return true;
    },
    async unskip(scheduleId, occurrence, guard) {
      const skipIdentity = guard?.skipIdentity;
      const expectedRevision = coerceExpectedScheduleRevision(guard?.expectedRevision);
      const named = coerceScheduleOccurrence(occurrence);
      if (named === undefined) {
        throw new TypeError('options.occurrence must be the occurrence to run after all');
      }
      await apply(scheduleId, {
        kind: 'unskip',
        occurrence: named,
        ...(skipIdentity === undefined ? {} : { skipIdentity }),
        expectedRevision,
      });
      return true;
    },
    async runNow(scheduleId) {
      const found = await find(scheduleId);
      const cause = found === undefined ? undefined : await chatCauseOf(found);
      if (cause !== undefined) throw new ScheduleChatUnavailableError(cause);
      const outcome = await apply(scheduleId, { kind: 'run-now' });
      if (outcome.status !== 'applied' || outcome.trigger === undefined) {
        throw new Error(`Schedule "${scheduleId}" could not start its run`);
      }
      return outcome.trigger;
    },
    async missed(scheduleId, read) {
      const found = await find(scheduleId);
      // The limit is checked first, as Weft checks it before it looks for the schedule.
      const rows = missedFiresOf(found?.record.missed ?? [], read?.limit);
      return found === undefined ? null : rows;
    },
    async agentName(scheduleId) {
      const found = await find(scheduleId);
      return found?.record.schedule.input.agentName;
    },
    async inputPreview(scheduleId) {
      const found = await find(scheduleId);
      return found === undefined
        ? undefined
        : scheduleInputPreview(found.record.schedule.input.input);
    },
    async continuesChat(scheduleId) {
      const found = await find(scheduleId);
      if (found === undefined) return undefined;
      const run = found.record.schedule.input;
      return run.sessionId !== undefined || run.continueChat === true;
    },
  };
}
