/**
 * COR-3185: a Temporal schedule's record and every change to it, made with Weft's own schedule
 * code. The record is Weft's `ScheduleState` with the missed-occurrence rows Weft keeps beside it,
 * so each change here is the change Weft's engine makes to its stored schedule: a pause, a resume,
 * a cancel, an update, a skip, a run started now, and a tick of the cadence, which starts the
 * occurrence due or records what it missed. Only the storage write is not Weft's: the controller
 * Workflow keeps the record.
 *
 * Nothing here reads a clock or starts anything. `now` is the controller Workflow's time, and a
 * Run to start is returned for the controller to start, so a step taken again decides the same.
 *
 * @module temporal/schedule-record
 */

import {
  type ScheduleLatenessSource,
  type ScheduleMissedFire,
  type ScheduleSummary,
  type ScheduleTriggerResult,
  SCHEDULE_MISSED_FIRE_LIMIT,
  SCHEDULE_SKIPPED_OCCURRENCE_LIMIT,
  describeMissedFires,
  earliestSkippableOccurrence,
  getNextScheduleOccurrence,
  isFiringScheduleOccurrence,
  isSkippedOccurrence,
  normalizeScheduleSpec,
  normalizeScheduleUpdateOptions,
  planScheduleTimerWork,
  resolveScheduleTimeZone,
  retainMissedFires,
  scheduleAfterWork,
  scheduleLateAfterMilliseconds,
  survivingSkips,
  toScheduleSummary,
  updatedNextFireAt,
  withSkippedOccurrences,
  withSkipsFrom,
  withoutSkip,
} from '@lostgradient/weft';

import { canonicalJson } from '../canonical-json';
import { toScheduleSpec } from '../schedule-spec';
import type {
  ScheduleAdvance,
  ScheduleAdvanceRequest,
  ScheduleCommand,
  ScheduleCommandOutcome,
  ScheduleControllerIdentity,
  ScheduleRecord,
  ScheduledRunResult,
  ScheduledRunStart,
  TemporalScheduledRun,
} from './schedule-contract';

type StoredSchedule = ScheduleRecord['schedule'];

/** Weft's error for a schedule that cannot take a command, as data. */
function refused(message: string): ScheduleCommandOutcome {
  return { status: 'refused', message };
}

function latenessOf(record: ScheduleRecord): ScheduleLatenessSource {
  return { options: { schedulerPollIntervalMs: record.pollIntervalMilliseconds } };
}

/** The command an occurrence's Run is started under: one per schedule and occurrence. */
export function occurrenceCommandId(scheduleId: string, occurrence: number): string {
  return `schedule/${scheduleId}/${occurrence}`;
}

/** The command the `count`th run a person started now is started under. */
export function manualCommandId(scheduleId: string, count: number): string {
  return `schedule/${scheduleId}/manual/${count}`;
}

/** What a new schedule is created with, once the driver has checked it as Weft does. */
export interface NewScheduleRecord {
  readonly scheduleId: string;
  readonly spec: string;
  readonly description?: string | undefined;
  readonly overlap?: 'skip' | 'allow' | undefined;
  readonly timeZone?: string | undefined;
  readonly run: TemporalScheduledRun;
  readonly now: number;
  readonly pollIntervalMilliseconds: number;
  readonly taskQueue: string;
}

/**
 * A new schedule's record, as `engine.schedule` writes it for Bureau's agent schedule: active, at
 * revision 1, with its next occurrence after `now`. The cadence text is read as Weft reads it, so
 * text Weft refuses (a macro, a seven-field expression) throws Weft's error here.
 */
export function createScheduleRecord(created: NewScheduleRecord): ScheduleRecord {
  const spec = normalizeScheduleSpec(toScheduleSpec(created.spec));
  const options = normalizeScheduleUpdateOptions({
    ...(created.description === undefined ? {} : { description: created.description }),
    ...(created.overlap === undefined ? {} : { overlap: created.overlap }),
    ...(created.timeZone === undefined ? {} : { timeZone: created.timeZone }),
  });
  const cadence =
    spec.kind === 'interval'
      ? { intervalMs: spec.intervalMs }
      : { cronExpression: spec.cronExpression };
  const timeZone = resolveScheduleTimeZone(spec, options.timeZone, undefined);
  const { now } = created;
  const schedule: StoredSchedule = {
    id: created.scheduleId,
    workflowType: 'agentRun',
    input: created.run,
    ...(options.description === undefined ? {} : { description: options.description }),
    ...cadence,
    timeZone,
    status: 'active',
    overlap: options.overlap ?? 'skip',
    backfill: false,
    revisionPolicy: 'active-at-fire',
    revision: 1,
    createdAt: now,
    updatedAt: now,
    nextFireAt: getNextScheduleOccurrence({ ...cadence, timeZone, createdAt: now }, now),
    missedFireCount: 0,
    skippedCount: 0,
    queuedRuns: [],
  };
  return {
    schedule,
    missed: [],
    manualRuns: 0,
    pollIntervalMilliseconds: created.pollIntervalMilliseconds,
    taskQueue: created.taskQueue,
  };
}

/** The record's schedule as `bureau.schedules.get` reads it: Weft's summary, without the input. */
export function scheduleSummaryOf(record: ScheduleRecord): ScheduleSummary {
  return toScheduleSummary(record.schedule);
}

/** The missed rows newest first, at most `limit`, as `listScheduleMissedFires` reads them. */
export function missedFiresOf(
  missed: readonly ScheduleMissedFire[],
  limit?: number,
): ScheduleMissedFire[] {
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) {
    throw new Error('options.limit must be a positive integer');
  }
  const take = Math.min(limit ?? SCHEDULE_MISSED_FIRE_LIMIT, SCHEDULE_MISSED_FIRE_LIMIT);
  return missed.toReversed().slice(0, take);
}

function withSchedule(record: ScheduleRecord, schedule: StoredSchedule): ScheduleRecord {
  return { ...record, schedule };
}

/** Weft's guard on a write: a revision the caller read that is no longer the schedule's. */
function staleRevision(
  schedule: StoredSchedule,
  expectedRevision: number | undefined,
): ScheduleCommandOutcome | undefined {
  return expectedRevision !== undefined && expectedRevision !== schedule.revision
    ? { status: 'stale-revision', expected: expectedRevision, current: schedule.revision }
    : undefined;
}

/** `pauseSchedule`: an active schedule pauses, keeping its skips; any other is left as it is. */
function pause(schedule: StoredSchedule, now: number): StoredSchedule {
  if (schedule.status !== 'active') return schedule;
  return {
    ...schedule,
    status: 'paused',
    revision: schedule.revision + 1,
    updatedAt: now,
    nextFireAt: getNextScheduleOccurrence(schedule, now),
    queuedRuns: [],
  };
}

/** `resumeSchedule`: a paused schedule resumes from its next occurrence after `now`. */
function resume(schedule: StoredSchedule, now: number): StoredSchedule | ScheduleCommandOutcome {
  if (schedule.status === 'cancelled') {
    return refused(`Schedule "${schedule.id}" has been cancelled and cannot be resumed`);
  }
  if (schedule.status === 'active') return schedule;
  const nextFireAt = getNextScheduleOccurrence(schedule, now);
  return {
    ...(withSkipsFrom(schedule, nextFireAt) as StoredSchedule),
    status: 'active',
    revision: schedule.revision + 1,
    updatedAt: now,
    nextFireAt,
  };
}

/** `cancelSchedule`: the schedule is cancelled and starts nothing again. */
function cancel(schedule: StoredSchedule, now: number): StoredSchedule {
  return {
    ...(withoutSkip(schedule) as StoredSchedule),
    status: 'cancelled',
    revision: schedule.status === 'cancelled' ? schedule.revision : schedule.revision + 1,
    updatedAt: now,
    nextFireAt: null,
    queuedRuns: [],
  };
}

/** `updateSchedule` for Bureau's agent schedule: a new cadence, and what else the update names. */
function update(
  schedule: StoredSchedule,
  command: Extract<ScheduleCommand, { kind: 'update' }>,
  now: number,
  lateness: ScheduleLatenessSource,
): StoredSchedule {
  const spec = normalizeScheduleSpec(toScheduleSpec(command.spec));
  const options = normalizeScheduleUpdateOptions({
    ...(command.description === undefined ? {} : { description: command.description }),
    ...(command.overlap === undefined ? {} : { overlap: command.overlap }),
    ...(command.timeZone === undefined ? {} : { timeZone: command.timeZone }),
  });
  const {
    cronExpression: _cron,
    intervalMs: _interval,
    pinnedRevision: _pinned,
    skippedOccurrences: _skipped,
    ...rest
  } = schedule;
  const cadence =
    spec.kind === 'interval'
      ? { intervalMs: spec.intervalMs }
      : { cronExpression: spec.cronExpression };
  const timeZone = resolveScheduleTimeZone(spec, options.timeZone, schedule.timeZone);
  const keepsIntervalGrid = spec.kind === 'interval' && schedule.intervalMs === spec.intervalMs;
  const anchor = keepsIntervalGrid ? schedule.createdAt : now;
  const updated = {
    ...rest,
    ...options,
    ...cadence,
    timeZone,
    ...(spec.kind === 'interval' && !keepsIntervalGrid ? { createdAt: now } : {}),
    ...(command.run === undefined ? {} : { input: command.run }),
    revision: schedule.revision + 1,
    updatedAt: now,
    nextFireAt: updatedNextFireAt(schedule, keepsIntervalGrid, () =>
      getNextScheduleOccurrence({ ...cadence, timeZone, createdAt: anchor }, now),
    ),
  } as StoredSchedule;
  const kept = survivingSkips(lateness, schedule, updated, now);
  return withSkippedOccurrences(updated, kept) as StoredSchedule;
}

/** `skipNextScheduleOccurrence`: one upcoming run starts none. */
function skip(
  schedule: StoredSchedule,
  occurrence: number | undefined,
  now: number,
  lateness: ScheduleLatenessSource,
): StoredSchedule | ScheduleCommandOutcome {
  const earliest = earliestSkippableOccurrence(lateness, schedule, now);
  if (earliest === null) {
    return refused(
      `Schedule "${schedule.id}" is ${schedule.status} and has no next occurrence to skip`,
    );
  }
  const skipped = occurrence ?? earliest;
  if (
    occurrence !== undefined &&
    (occurrence < earliest || !isFiringScheduleOccurrence(schedule, occurrence))
  ) {
    return { status: 'not-next', occurrence, next: earliest };
  }
  if (isSkippedOccurrence(schedule, skipped)) return schedule;
  const kept = withSkipsFrom(schedule, earliest).skippedOccurrences ?? [];
  if (kept.length >= SCHEDULE_SKIPPED_OCCURRENCE_LIMIT) {
    return refused(
      `Schedule "${schedule.id}" already skips ${String(kept.length)} occurrences, ` +
        'the most it keeps; run one of them after all first',
    );
  }
  return {
    ...(withSkippedOccurrences(schedule, [...kept, skipped]) as StoredSchedule),
    updatedAt: now,
  };
}

/** `unskipScheduleOccurrence`: a skipped upcoming run starts after all. */
function unskip(
  schedule: StoredSchedule,
  occurrence: number,
  now: number,
  lateness: ScheduleLatenessSource,
): StoredSchedule | ScheduleCommandOutcome {
  const earliest = earliestSkippableOccurrence(lateness, schedule, now);
  if (earliest === null) {
    return refused(
      `Schedule "${schedule.id}" is ${schedule.status} and has no next occurrence to skip`,
    );
  }
  if (occurrence < earliest) return { status: 'not-next', occurrence, next: earliest };
  if (!isSkippedOccurrence(schedule, occurrence)) return schedule;
  const kept = (withSkipsFrom(schedule, earliest).skippedOccurrences ?? []).filter(
    (at) => at !== occurrence,
  );
  return { ...(withSkippedOccurrences(schedule, kept) as StoredSchedule), updatedAt: now };
}

function startOf(
  identity: ScheduleControllerIdentity,
  record: ScheduleRecord,
  commandId: string,
  occurrence: number | undefined,
): ScheduledRunStart {
  const { schedule } = record;
  return {
    scope: identity.scope,
    taskQueue: record.taskQueue,
    scheduleId: schedule.id,
    principal: identity.principal,
    commandId,
    run: schedule.input,
    ...(occurrence === undefined ? {} : { occurrence }),
    overlap: schedule.overlap,
    ...(schedule.currentWorkflowId === undefined
      ? {}
      : { blockingRunId: schedule.currentWorkflowId }),
  };
}

function applyCommand(
  { identity, record, now }: ScheduleAdvanceRequest,
  command: ScheduleCommand,
): ScheduleAdvance {
  const { schedule } = record;
  const lateness = latenessOf(record);
  if (command.kind === 'run-now') {
    if (schedule.status === 'cancelled') {
      return {
        record,
        outcome: refused(`Schedule "${schedule.id}" has been cancelled and cannot be run`),
      };
    }
    const manualRuns = record.manualRuns + 1;
    const next = { ...record, manualRuns };
    return {
      record: next,
      start: startOf(identity, next, manualCommandId(schedule.id, manualRuns), undefined),
    };
  }
  const stale = staleRevision(schedule, command.expectedRevision);
  if (stale !== undefined) return { record, outcome: stale };
  let changed: StoredSchedule | ScheduleCommandOutcome;
  try {
    switch (command.kind) {
      case 'pause':
        changed = pause(schedule, now);
        break;
      case 'resume':
        changed = resume(schedule, now);
        break;
      case 'cancel':
        changed = cancel(schedule, now);
        break;
      case 'update':
        changed = update(schedule, command, now, lateness);
        break;
      case 'skip':
        changed = skip(schedule, command.occurrence, now, lateness);
        break;
      case 'unskip':
        changed = unskip(schedule, command.occurrence, now, lateness);
        break;
    }
  } catch (error) {
    // Weft's own validation of an update's cadence and options throws its own message.
    return { record, outcome: refused(error instanceof Error ? error.message : String(error)) };
  }
  if ('status' in changed && !('id' in changed)) return { record, outcome: changed };
  // A command that leaves the schedule as it was, as a pause of a paused one, writes nothing.
  const next = changed as StoredSchedule;
  return {
    record: withSchedule(record, next),
    outcome: { status: 'applied', changed: next !== schedule },
  };
}

/**
 * A tick of the cadence at `now`, as Weft's schedule timer takes one: an occurrence reached within
 * the late limit starts its Run, one reached later starts nothing and every occurrence up to `now`
 * is missed (`late`), and a wall-clock time a daylight-saving gap swallowed is missed (`dst-gap`).
 * A Bureau schedule never backfills, so a tick starts at most one Run.
 */
function wake(
  { identity, record, now }: ScheduleAdvanceRequest,
  lateSince: number,
): ScheduleAdvance {
  const { schedule } = record;
  if (schedule.status !== 'active' || schedule.nextFireAt === null || now < schedule.nextFireAt) {
    return { record };
  }
  const active = { ...schedule, nextFireAt: schedule.nextFireAt };
  const lateAfter = scheduleLateAfterMilliseconds(latenessOf(record));
  const planned = planScheduleTimerWork(
    active,
    { fireAt: active.nextFireAt },
    now,
    lateAfter,
    Math.max(active.nextFireAt, lateSince),
  );
  if (planned === null) return { record };
  const described = describeMissedFires(schedule, planned.missed, now);
  const missed = retainMissedFires(record.missed, described.rows);
  const counted: StoredSchedule = { ...schedule, ...described.counters, updatedAt: now };
  const [occurrence] = planned.occurrencesToProcess;
  // The planner leaves out an occurrence a person skipped, and the end of a daylight-saving gap.
  if (occurrence === undefined) {
    const after = scheduleAfterWork(counted, planned) as StoredSchedule;
    return { record: { ...record, schedule: after, missed } };
  }
  const after = scheduleAfterWork(
    { ...counted, lastFireAt: occurrence },
    planned,
  ) as StoredSchedule;
  const next = { ...record, schedule: after, missed };
  return {
    record: next,
    start: startOf(identity, next, occurrenceCommandId(schedule.id, occurrence), occurrence),
  };
}

function withoutCurrent(schedule: StoredSchedule): StoredSchedule {
  const { currentWorkflowId: _current, ...rest } = schedule;
  return rest;
}

/**
 * What an occurrence's start did to the record, as Weft records it: a started Run becomes the
 * schedule's current one unless overlap is `allow`, and a Run the `skip` policy dropped counts in
 * `skippedCount`. A chat the schedule continues is the first started Run's session.
 */
function settle(
  { record, now }: ScheduleAdvanceRequest,
  start: ScheduledRunStart,
  result: ScheduledRunResult,
): ScheduleAdvance {
  let schedule = record.schedule;
  if (result.outcome !== 'skipped' && result.blockingEnded) schedule = withoutCurrent(schedule);
  let trigger: ScheduleTriggerResult | undefined;
  if (result.outcome === 'skipped') {
    schedule = { ...schedule, skippedCount: schedule.skippedCount + 1, lastSkippedAt: now };
    trigger = { outcome: 'skipped', blockingWorkflowId: result.blockingRunId };
  } else if (result.outcome === 'started') {
    if (schedule.overlap !== 'allow') schedule = { ...schedule, currentWorkflowId: result.runId };
    const run = schedule.input;
    // The chat is the one this schedule's run named: an update since may have given it another.
    if (
      run.continueChat === true &&
      run.sessionId === undefined &&
      canonicalJson(start.run) === canonicalJson(run)
    ) {
      const { continueChat: _made, ...rest } = run;
      schedule = { ...schedule, input: { ...rest, sessionId: result.sessionId } };
    }
    trigger = { outcome: 'started', workflowId: result.runId };
  }
  return {
    record: withSchedule(record, schedule),
    outcome:
      start.occurrence === undefined
        ? trigger === undefined
          ? refused(`Schedule "${record.schedule.id}" could not start its run: ${reasonOf(result)}`)
          : { status: 'applied', changed: true, trigger }
        : undefined,
  };
}

function reasonOf(result: ScheduledRunResult): string {
  return result.outcome === 'not-started' ? result.reason : result.outcome;
}

/** One step of a schedule controller, which the `bureauAdvanceSchedule` Activity takes. */
export function advanceSchedule(request: ScheduleAdvanceRequest): ScheduleAdvance {
  switch (request.step.kind) {
    case 'command':
      return applyCommand(request, request.step.command);
    case 'wake':
      return wake(request, request.step.lateSince);
    case 'settle':
      return settle(request, request.step.start, request.step.result);
  }
}
