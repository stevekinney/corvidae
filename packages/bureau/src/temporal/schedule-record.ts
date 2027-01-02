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
  skipIdentityOf,
  survivingSkips,
  toScheduleSummary,
  updatedNextFireAt,
  withSkippedOccurrences,
  withSkipsFrom,
  withoutSkip,
} from '@lostgradient/weft';

import { payloadText } from '@lostgradient/operative';

import { toScheduleSpec } from '../schedule-spec';
import {
  SCHEDULE_NOTICE_LIMIT,
  SCHEDULE_TRANSITION_KEY_LIMIT,
  type ScheduleAdvance,
  type ScheduleAdvanceRequest,
  type ScheduleCommand,
  type ScheduleCommandOutcome,
  type ScheduleControllerIdentity,
  type ScheduleOccurrenceNotice,
  type ScheduleRecord,
  type ScheduledRunEnd,
  type ScheduledRunResult,
  type ScheduledRunStart,
  type TemporalScheduledRun,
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
function occurrenceCommandId(scheduleId: string, occurrence: number): string {
  return `schedule/${scheduleId}/${occurrence}`;
}

/** The command the `count`th run a person started now is started under. */
function manualCommandId(scheduleId: string, count: number): string {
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
    running: [],
    transitions: [],
    notices: [],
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
  { occurrence, skipIdentity: identity }: Extract<ScheduleCommand, { kind: 'skip' }>,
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
  // A command of a host that doesn't make identities leaves the skip without one.
  const identities = [
    ...(schedule.skipIdentities ?? []),
    ...(identity === undefined ? [] : [{ occurrence: skipped, identity }]),
  ];
  return {
    ...(withSkippedOccurrences(schedule, [...kept, skipped], identities) as StoredSchedule),
    updatedAt: now,
  };
}

/** `unskipScheduleOccurrence`: a skipped upcoming run starts after all. */
function unskip(
  schedule: StoredSchedule,
  { occurrence, skipIdentity }: Extract<ScheduleCommand, { kind: 'unskip' }>,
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
  if (skipIdentity !== undefined && skipIdentityOf(schedule, occurrence) !== skipIdentity) {
    return { status: 'skip-changed', occurrence };
  }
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
  const slot =
    occurrence === undefined ? `manual/${String(record.manualRuns)}` : String(occurrence);
  return {
    scope: identity.scope,
    taskQueue: record.taskQueue,
    scheduleId: schedule.id,
    principal: identity.principal,
    commandId,
    slot,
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
    const start = startOf(identity, next, manualCommandId(schedule.id, manualRuns), undefined);
    // Weft announces a run started now as an attempt with no occurrence.
    return { record: next, start, notices: [attemptedOf(start)] };
  }
  if (command.kind === 'transition-applied') {
    return {
      record,
      outcome: { status: 'applied', changed: record.transitions.includes(command.key) },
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
        changed = skip(schedule, command, now, lateness);
        break;
      case 'unskip':
        changed = unskip(schedule, command, now, lateness);
        break;
    }
  } catch (error) {
    // Weft's own validation of an update's cadence and options throws its own message.
    return { record, outcome: refused(error instanceof Error ? error.message : String(error)) };
  }
  if ('status' in changed && !('id' in changed)) return { record, outcome: changed };
  // A command that leaves the schedule as it was, as a pause of a paused one, writes nothing.
  const didChange = changed !== schedule;
  const key = 'transitionKey' in command ? command.transitionKey : undefined;
  const next = withSchedule(record, changed);
  return {
    // The Bureau records a transition that changed the schedule, and finds it by this key.
    record:
      didChange && key !== undefined
        ? {
            ...next,
            transitions: [...record.transitions, key].slice(-SCHEDULE_TRANSITION_KEY_LIMIT),
          }
        : next,
    outcome: { status: 'applied', changed: didChange },
  };
}

function attemptedOf(start: ScheduledRunStart): ScheduleOccurrenceNotice {
  return {
    kind: 'attempted',
    key: `attempted:${start.scheduleId}:${start.slot}`,
    ...(start.occurrence === undefined ? {} : { occurrence: start.occurrence }),
  };
}

/**
 * A tick of the cadence at `now`, as Weft's schedule timer takes one: an occurrence reached within
 * the late limit starts its Run, one reached later starts nothing and every occurrence up to `now`
 * is missed (`late`), and a wall-clock time a daylight-saving gap swallowed is missed (`dst-gap`).
 * A Bureau schedule never backfills, so a tick starts at most one Run.
 */
function wake({ identity, record, now }: ScheduleAdvanceRequest): ScheduleAdvance {
  const { schedule } = record;
  if (schedule.status !== 'active' || schedule.nextFireAt === null || now < schedule.nextFireAt) {
    return { record };
  }
  const active = { ...schedule, nextFireAt: schedule.nextFireAt };
  const lateAfter = scheduleLateAfterMilliseconds(latenessOf(record));
  // Lateness counts from the occurrence's own time, as Weft's tick counts it from the fire time
  // when it waited behind a control's write (`schedule-timer.ts`).
  const planned = planScheduleTimerWork(
    active,
    { fireAt: active.nextFireAt },
    now,
    lateAfter,
    active.nextFireAt,
  );
  if (planned === null) return { record };
  const described = describeMissedFires(schedule, planned.missed, now);
  const missed = retainMissedFires(record.missed, described.rows);
  // Each batch of misses is announced as Weft's engine announces it, once.
  const notices: ScheduleOccurrenceNotice[] = described.announce.map((miss) => ({
    kind: 'missed',
    key: `missed:${schedule.id}:${miss.reason}:${String(miss.windowStart)}-${String(miss.windowEnd)}`,
    reason: miss.reason,
    count: miss.count,
    windowStart: miss.windowStart,
    windowEnd: miss.windowEnd,
  }));
  const counted: StoredSchedule = { ...schedule, ...described.counters, updatedAt: now };
  const [occurrence] = planned.occurrencesToProcess;
  // The planner leaves out an occurrence a person skipped, and the end of a daylight-saving gap.
  if (occurrence === undefined) {
    const after = scheduleAfterWork(counted, planned) as StoredSchedule;
    return { record: { ...record, schedule: after, missed }, notices };
  }
  const after = scheduleAfterWork(
    { ...counted, lastFireAt: occurrence },
    planned,
  ) as StoredSchedule;
  const next = { ...record, schedule: after, missed };
  const start = startOf(identity, next, occurrenceCommandId(schedule.id, occurrence), occurrence);
  return { record: next, start, notices: [...notices, attemptedOf(start)] };
}

/**
 * A tick that could not be taken: the schedule pauses at its next occurrence after `now`, as
 * Weft's `pauseScheduleAfterTimerFailure` writes it.
 */
function pauseAfterFailure({ record, now }: ScheduleAdvanceRequest): ScheduleAdvance {
  const { schedule } = record;
  if (schedule.status !== 'active') return { record };
  return {
    record: withSchedule(record, {
      ...schedule,
      status: 'paused',
      revision: schedule.revision + 1,
      updatedAt: now,
      nextFireAt: getNextScheduleOccurrence(schedule, now),
    }),
  };
}

/**
 * A Run the schedule started has ended: it is no longer the schedule's current Run, as Weft clears
 * it when the Run ends, and its end is announced, `schedule.completed` or `schedule.failed`.
 */
function ended(
  { record, now }: ScheduleAdvanceRequest,
  runId: string,
  end: ScheduledRunEnd,
): ScheduleAdvance {
  if (!record.running.some((run) => run.runId === runId)) return { record };
  const running = record.running.filter((run) => run.runId !== runId);
  const schedule =
    record.schedule.currentWorkflowId === runId
      ? { ...withoutCurrent(record.schedule), updatedAt: now }
      : record.schedule;
  return {
    record: { ...record, schedule, running },
    notices: [{ kind: 'ended', key: `ended:${runId}`, runId, end }],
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
  let { running } = record;
  if (result.outcome !== 'skipped' && result.blockingEnded) schedule = withoutCurrent(schedule);
  let trigger: ScheduleTriggerResult | undefined;
  const notices: ScheduleOccurrenceNotice[] = [];
  if (result.outcome === 'skipped') {
    schedule = { ...schedule, skippedCount: schedule.skippedCount + 1, lastSkippedAt: now };
    trigger = { outcome: 'skipped', blockingWorkflowId: result.blockingRunId };
    notices.push({
      kind: 'skipped',
      key: `skipped:${start.scheduleId}:${start.slot}`,
      policy: start.overlap,
      ...(start.occurrence === undefined ? {} : { occurrence: start.occurrence }),
      blockingRunId: result.blockingRunId,
    });
  } else if (result.outcome === 'started') {
    if (schedule.overlap !== 'allow') schedule = { ...schedule, currentWorkflowId: result.runId };
    if (!running.some((run) => run.runId === result.runId)) {
      running = [...running, { runId: result.runId, sessionId: result.sessionId }];
    }
    const run = schedule.input;
    // The chat is the one this schedule's run named: an update since may have given it another.
    // Its first Run made it, so every later Run continues it.
    if (
      run.continueChat === true &&
      result.unstartable !== true &&
      start.run.continueChat === true &&
      start.run.chatCommandId === run.chatCommandId &&
      (start.run.agentName === run.agentName || start.run.agentName === run.renamedSessionAgentName)
    ) {
      const { continueChat: _made, chatCommandId: _command, ...rest } = run;
      schedule = { ...schedule, input: { ...rest, sessionId: result.sessionId } };
    }
    trigger = { outcome: 'started', workflowId: result.runId };
    // The fire as Weft's engine reports it, which the Bureau records as a tick and an audit entry.
    notices.push({
      kind: 'fired',
      key: `fired:${start.scheduleId}:${start.slot}`,
      runId: result.runId,
      sessionId: result.sessionId,
      agentName: start.run.agentName,
      message: payloadText(start.run.input),
      manual: start.occurrence === undefined,
    });
  }
  return {
    record: { ...withSchedule(record, schedule), running },
    notices,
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

/**
 * One step of a schedule controller, which the `bureauAdvanceSchedule` Activity takes. What the
 * step announces is queued on the record too, for the controller to hand the Bureau in order.
 */
export function advanceSchedule(request: ScheduleAdvanceRequest): ScheduleAdvance {
  const advanced = takeStep(request);
  const notices = advanced.notices ?? [];
  if (notices.length === 0) return advanced;
  const queued = [...advanced.record.notices, ...notices].slice(-SCHEDULE_NOTICE_LIMIT);
  return { ...advanced, record: { ...advanced.record, notices: queued } };
}

function takeStep(request: ScheduleAdvanceRequest): ScheduleAdvance {
  switch (request.step.kind) {
    case 'command':
      return applyCommand(request, request.step.command);
    case 'wake':
      return wake(request);
    case 'settle':
      return settle(request, request.step.start, request.step.result);
    case 'ended':
      return ended(request, request.step.runId, request.step.end);
    case 'pause-after-failure':
      return pauseAfterFailure(request);
  }
}
