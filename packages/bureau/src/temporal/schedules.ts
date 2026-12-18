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
  type ScheduleSummary,
  ScheduleOccurrenceNotNextError,
  ScheduleStaleRevisionError,
  coerceExpectedScheduleRevision,
  coerceScheduleOccurrence,
  matchesScheduleFilter,
  normalizeScheduleFilter,
} from '@lostgradient/weft';
import {
  type Client,
  type WorkflowHandle,
  WorkflowNotFoundError,
  WorkflowUpdateFailedError,
} from '@temporalio/client';

import { BureauError, UnknownScheduleAgentError, toBadRequest } from '../bureau-errors';
import type { DurableScheduleDefinition, DurableScheduleUpdate } from '../bureau-types/schedules';
import { canonicalJson } from '../canonical-json';
import { ownerFromPrincipal, ownerOrLocal } from '../owner-of-record';
import { rejectReservedIdentifier, replaceInputText } from '../run-request-validation';
import { scheduleInputPreview } from '../schedule-input-preview';
import type { AgentExecutionSchedules } from '../weft-execution-driver';
import type { TemporalAgentDefinition } from './contract';
import {
  type ScheduleCommand,
  type ScheduleCommandOutcome,
  type ScheduleControllerIdentity,
  type ScheduleControllerStart,
  type ScheduleRecord,
  type TemporalScheduledRun,
  scheduleCommandUpdate,
  scheduleControllerWorkflowName,
  scheduleMemoKey,
  scheduleRecordMemoKey,
} from './schedule-contract';
import { createScheduleRecord, missedFiresOf, scheduleSummaryOf } from './schedule-record';

/** A schedule ID this driver mints: its Bureau's prefix and a random UUID. */
const schedulePattern = /^bureau-recurring-[0-9a-f]{64}-[0-9a-f-]{36}$/;
/** A Run's reference, `<Workflow ID>@<Run ID>`. */
const runReferencePattern = /^(.+)@([0-9a-f-]{36})$/;

function digest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

/** What the driver knows of a context a schedule names: its owner and the agent it runs. */
interface ScheduledContext {
  readonly principal: string;
  readonly agentName: string | undefined;
}

export interface TemporalSchedulesOptions {
  readonly scope: string;
  readonly client: Pick<Client, 'workflow'>;
  readonly taskQueue: string;
  /** The agent's pinned definition, as the driver resolves it for a start. */
  readonly definitionOf: (agentName: string) => Promise<TemporalAgentDefinition | undefined>;
  /** The Temporal context `contextId`, or `undefined` when this Bureau holds no such context. */
  readonly context: (contextId: string) => Promise<ScheduledContext | undefined>;
  /** The poll interval Weft's late limit is read from (`schedulerPollIntervalMs`). */
  readonly pollIntervalMilliseconds: number;
}

interface FoundSchedule {
  readonly identity: ScheduleControllerIdentity;
  readonly record: ScheduleRecord;
  readonly handle: WorkflowHandle;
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
  const workflows = client.workflow;
  const scopePrefix = `bureau-recurring-${digest([scope])}-`;
  const owns = (scheduleId: string) =>
    typeof scheduleId === 'string' && schedulePattern.test(scheduleId);

  /** The schedule `scheduleId` of this Bureau, read from its controller's memo. */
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
    if (description.type !== scheduleControllerWorkflowName) return undefined;
    const identity = identityOf(description.memo?.[scheduleMemoKey]);
    const record = recordOf(description.memo?.[scheduleRecordMemoKey], scheduleId);
    if (identity?.scope !== scope || identity.scheduleId !== scheduleId || record === undefined) {
      return undefined;
    }
    return { identity, record: await withCurrentRun(record), handle };
  }

  /**
   * The record with its current Run as Weft reports it: Weft clears a schedule's current Run when
   * the Run ends, dated then, so a Run that has ended is read as cleared at its close. The
   * controller clears it too, at the next occurrence it takes.
   */
  async function withCurrentRun(record: ScheduleRecord): Promise<ScheduleRecord> {
    const current = record.schedule.currentWorkflowId;
    const reference = current === undefined ? null : runReferencePattern.exec(current);
    if (reference === null || reference[1] === undefined) return record;
    let closedAt: number;
    try {
      const description = await workflows
        .getHandle(reference[1], reference[2], { followRuns: false })
        .describe();
      if (description.status.name === 'RUNNING') return record;
      closedAt = description.closeTime?.getTime() ?? record.schedule.updatedAt;
    } catch (error) {
      if (!(error instanceof WorkflowNotFoundError)) throw error;
      closedAt = record.schedule.updatedAt;
    }
    const { currentWorkflowId: _ended, ...schedule } = record.schedule;
    return {
      ...record,
      schedule: { ...schedule, updatedAt: Math.max(schedule.updatedAt, closedAt) },
    };
  }

  async function command(
    found: FoundSchedule,
    sent: ScheduleCommand,
  ): Promise<ScheduleCommandOutcome> {
    try {
      return await found.handle.executeUpdate<ScheduleCommandOutcome, [ScheduleCommand]>(
        scheduleCommandUpdate,
        { args: [sent] },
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
    const outcome = await command(found, sent);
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
      throw new BureauError('Session not found', 'NOT_FOUND');
    }
    return held;
  }

  async function pinned(agentName: string): Promise<TemporalAgentDefinition> {
    const definition = await definitionOf(agentName);
    if (definition === undefined) throw new UnknownScheduleAgentError(agentName);
    return definition;
  }

  return {
    owns,
    async owner(scheduleId) {
      const found = await find(scheduleId);
      return found === undefined ? undefined : ownerOrLocal(found.identity.principal);
    },
    async create(requested) {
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
      const run: TemporalScheduledRun = {
        agentName: definition.agentName,
        input: definition.input,
        scheduleId: '',
        principal: owner,
        ...(sessionId === undefined ? {} : { sessionId }),
        ...(definition.continueChat === true ? { continueChat: true as const } : {}),
        definition: agentDefinition,
      };
      const scheduleId = `${scopePrefix}${randomUUID()}`;
      const record = createScheduleRecord({
        scheduleId,
        spec: definition.spec,
        description: definition.description,
        overlap: definition.overlap,
        timeZone: definition.timeZone,
        run: { ...run, scheduleId },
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
      await workflows.start(scheduleControllerWorkflowName, {
        workflowId: scheduleId,
        taskQueue,
        args: [start],
        memo: { [scheduleMemoKey]: identity, [scheduleRecordMemoKey]: record },
        workflowIdReusePolicy: 'REJECT_DUPLICATE',
      });
      return scheduleSummaryOf(record);
    },
    async get(scheduleId) {
      const found = await find(scheduleId);
      return found === undefined ? null : scheduleSummaryOf(found.record);
    },
    async list(filter?: ScheduleFilter) {
      const normalized = normalizeScheduleFilter(filter);
      const query = `WorkflowType = '${scheduleControllerWorkflowName}' AND WorkflowId STARTS_WITH '${scopePrefix}'`;
      const ids: string[] = [];
      for await (const info of workflows.list({ query })) ids.push(info.workflowId);
      // Visibility can lag the memo, so each schedule is read again by ID.
      const summaries: ScheduleSummary[] = [];
      for (const scheduleId of new Set(ids)) {
        const found = await find(scheduleId);
        if (found !== undefined && matchesScheduleFilter(found.record.schedule, normalized)) {
          summaries.push(scheduleSummaryOf(found.record));
        }
      }
      return summaries;
    },
    async pause(scheduleId, guard) {
      const expectedRevision = coerceExpectedScheduleRevision(guard?.expectedRevision);
      return changedBy(await apply(scheduleId, { kind: 'pause', expectedRevision }));
    },
    async resume(scheduleId, guard) {
      const expectedRevision = coerceExpectedScheduleRevision(guard?.expectedRevision);
      return changedBy(await apply(scheduleId, { kind: 'resume', expectedRevision }));
    },
    async cancel(scheduleId, guard) {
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
      return changedBy(await apply(scheduleId, { kind: 'cancel', expectedRevision }));
    },
    async update(scheduleId, requested, guard) {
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
        const held = await contextFor(change.sessionId.trim(), owner);
        if (held.agentName !== undefined && held.agentName !== nextAgent) {
          throw new BureauError(
            `Schedule "${scheduleId}" would run agent "${nextAgent}" in a chat that belongs to agent "${held.agentName}". Start a new chat with the change, or keep the agent.`,
            'BAD_REQUEST',
          );
        }
      } else if (nextSession !== undefined && change.agentName !== undefined) {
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
      const { sessionId: _session, continueChat: _chat, ...kept } = stored;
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
              ? { continueChat: true as const }
              : {}),
          }
        : undefined;
      // What was read decided the update, so the write is fenced to the revision read when the
      // caller named none, as on Weft.
      const fenced = changesRun || change.overlap === 'allow';
      const expectedRevision =
        guardRevision ?? (fenced ? found.record.schedule.revision : undefined);
      const outcome = await command(found, {
        kind: 'update',
        spec: change.spec,
        ...(change.description === undefined ? {} : { description: change.description }),
        ...(change.overlap === undefined ? {} : { overlap: change.overlap }),
        ...(change.timeZone === undefined ? {} : { timeZone: change.timeZone }),
        ...(run === undefined ? {} : { run }),
        ...(expectedRevision === undefined ? {} : { expectedRevision }),
      });
      raise(scheduleId, outcome);
      return true;
    },
    async skipNext(scheduleId, guard, occurrence) {
      const expectedRevision = coerceExpectedScheduleRevision(guard?.expectedRevision);
      await apply(scheduleId, {
        kind: 'skip',
        occurrence: coerceScheduleOccurrence(occurrence),
        expectedRevision,
      });
      return true;
    },
    async unskip(scheduleId, occurrence, guard) {
      const expectedRevision = coerceExpectedScheduleRevision(guard?.expectedRevision);
      const named = coerceScheduleOccurrence(occurrence);
      if (named === undefined) {
        throw new TypeError('options.occurrence must be the occurrence to run after all');
      }
      await apply(scheduleId, { kind: 'unskip', occurrence: named, expectedRevision });
      return true;
    },
    async runNow(scheduleId) {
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
