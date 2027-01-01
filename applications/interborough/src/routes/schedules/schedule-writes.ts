/**
 * Pause, resume, and cancel a schedule through the service that owns it (`lib/schedule-kinds.ts`).
 * A schedule is never written through the wrong one: the Bureau's agent schedule goes through
 * `bureau.schedules.*` with the revision the caller read, a workflow file's through
 * `bureau.workflows.pause` and `resume` with the hash of the file the caller read, and any other
 * through the engine, which has no stale check.
 */
import type { HttpClient, ScheduleSummary } from '@lostgradient/weft';
import { HttpClientError, isWeftFault } from '@lostgradient/weft/client';

import {
  bureauSpecOf,
  cancelAgentSchedule,
  isOccurrenceNotNext,
  isSkipChanged,
  listAgentScheduleMissed,
  pauseAgentSchedule,
  resumeAgentSchedule,
  runNowAgentSchedule,
  skipNextAgentSchedule,
  unskipAgentSchedule,
  updateAgentSchedule,
  type MissedFire,
  type RunNowOutcome,
} from '~/src/lib/bureau-schedules.ts';
import { outlivingFetch } from '~/src/lib/outliving-fetch.ts';
import { AGENT_RUN_TYPE, type ScheduleKind } from '~/src/lib/schedule-kinds.ts';
import {
  pauseWorkflowFile,
  resumeWorkflowFile,
  startWorkflowFile,
} from '~/src/lib/workflow-files.ts';
import { triggerInput } from './schedule-detail-model.ts';
import {
  cancelSchedule,
  listScheduleMissed,
  pauseSchedule,
  resumeSchedule,
  runNowSchedule,
  skipNextSchedule,
  unskipSchedule,
  type ScheduleControlClient,
} from './schedule-queries.ts';

/** A schedule as the page read it, and what owns it. */
export type ScheduleTarget = {
  readonly schedule: Pick<ScheduleSummary, 'id' | 'revision' | 'status' | 'skipIdentities'>;
  readonly kind: ScheduleKind;
};

/** A schedule as the page read it with its cadence, which moving it to a new chat sends back. */
export type ContinuingTarget = ScheduleTarget & {
  readonly schedule: Pick<ScheduleSummary, 'cronExpression' | 'intervalMs'>;
};

/** What a kind of schedule can be asked to do. */
export type ScheduleActions = {
  readonly pause: boolean;
  readonly resume: boolean;
  readonly cancel: boolean;
  /**
   * Skip an upcoming run, or take a skip back: a schedule that is not cancelled. A paused one lists
   * no upcoming runs, except a workflow file's schedule the Bureau holds while its file cannot
   * load, whose runs are still coming and can be skipped.
   */
  readonly skip: boolean;
  /**
   * Start one run now: a schedule that is not cancelled, paused included. A workflow file's
   * schedule starts the file with the values its trigger sends, which it refuses while the file
   * cannot load.
   */
  readonly runNow: boolean;
  readonly edit: boolean;
  /** Where its cadence is edited when that is not here: the workflow's editor. */
  readonly editInWorkflow: boolean;
};

/**
 * The actions a schedule offers. A cancelled schedule offers none. A workflow file's schedule can
 * be paused and resumed only while its file is one the Bureau can use and has a hash to name; the
 * rest of what changes it is the file's. A kind that is not known offers nothing.
 */
export function actionsOf(target: ScheduleTarget): ScheduleActions {
  const none = {
    pause: false,
    resume: false,
    cancel: false,
    skip: false,
    runNow: false,
    edit: false,
    editInWorkflow: false,
  };
  if (target.schedule.status === 'cancelled') return none;
  const { status } = target.schedule;
  switch (target.kind.kind) {
    case 'agent-run':
    case 'code':
      return {
        pause: status === 'active',
        resume: status === 'paused',
        cancel: true,
        skip: true,
        runNow: true,
        edit: true,
        editInWorkflow: false,
      };
    case 'workflow-file': {
      const writable = target.kind.file.state === 'ready' && target.kind.file.hash !== null;
      return {
        pause: writable && status === 'active',
        resume: writable && status === 'paused',
        cancel: false,
        // A skip is bookkeeping on the engine's schedule, not a change to the file, so a file's
        // schedule can have its runs skipped as any other, the one held while its file cannot
        // load included.
        skip: true,
        runNow: true,
        edit: false,
        editInWorkflow: true,
      };
    }
    case 'unknown':
      return none;
  }
}

function fileHash(target: ScheduleTarget): string {
  if (target.kind.kind !== 'workflow-file' || target.kind.file.hash === null) {
    throw new Error('The workflow file has no hash to name, so it cannot be written.');
  }
  return target.kind.file.hash;
}

function refuse(target: ScheduleTarget, action: string): never {
  throw new Error(`A ${target.kind.kind} schedule cannot be ${action} from here.`);
}

export async function pauseTarget(client: HttpClient, target: ScheduleTarget): Promise<void> {
  switch (target.kind.kind) {
    case 'agent-run':
      await pauseAgentSchedule(target.schedule.id, target.schedule.revision);
      return;
    case 'workflow-file':
      await pauseWorkflowFile(target.kind.file.id, fileHash(target));
      return;
    case 'code':
      await assertUnchanged(client, target);
      await pauseSchedule(client, target.schedule.id);
      return;
    case 'unknown':
      return refuse(target, 'paused');
  }
}

export async function resumeTarget(client: HttpClient, target: ScheduleTarget): Promise<void> {
  switch (target.kind.kind) {
    case 'agent-run':
      await resumeAgentSchedule(target.schedule.id, target.schedule.revision);
      return;
    case 'workflow-file':
      await resumeWorkflowFile(target.kind.file.id, fileHash(target));
      return;
    case 'code':
      await assertUnchanged(client, target);
      await resumeSchedule(client, target.schedule.id);
      return;
    case 'unknown':
      return refuse(target, 'resumed');
  }
}

export async function cancelTarget(client: HttpClient, target: ScheduleTarget): Promise<void> {
  switch (target.kind.kind) {
    case 'agent-run':
      await cancelAgentSchedule(target.schedule.id, target.schedule.revision);
      return;
    case 'code':
      await assertUnchanged(client, target);
      await cancelSchedule(client, target.schedule.id);
      return;
    case 'workflow-file':
    case 'unknown':
      return refuse(target, 'cancelled');
  }
}

/**
 * Moves a schedule that can't go on in its chat to a new one (COR-3729), which the Bureau names and
 * the next run makes. Nothing else about the schedule changes: its cadence is sent back as it was
 * read, because an update always names one.
 */
export async function continueInNewChat(target: ContinuingTarget): Promise<void> {
  const { cronExpression, intervalMs } = target.schedule;
  const spec =
    cronExpression === undefined
      ? intervalMs === undefined
        ? undefined
        : { every: intervalMs }
      : { cron: cronExpression };
  if (target.kind.kind !== 'agent-run' || spec === undefined) {
    return refuse(target, 'moved to a new chat');
  }
  await updateAgentSchedule(
    target.schedule.id,
    { spec: bureauSpecOf(spec), continueChat: true },
    target.schedule.revision,
  );
}

/**
 * A write that the schedule it was made for is no longer the one the person saw. The engine's
 * pause, resume, and cancel have no revision to compare inside their own write, so the page reads
 * the schedule again just before it writes and refuses when its revision or status moved. This
 * narrows the window to one round trip and does not close it; the Bureau's schedules close it,
 * because they compare inside the write. A skip names the run it means and the server compares that
 * inside its own write, so a fire between the read and the skip is refused there and is raised as
 * this too ({@link skipNextTarget}).
 */
export class StaleScheduleError extends Error {
  readonly scheduleId: string;

  constructor(scheduleId: string) {
    super(`Schedule "${scheduleId}" changed since it was read.`);
    this.name = 'StaleScheduleError';
    this.scheduleId = scheduleId;
  }
}

/** Refuses a write to an engine schedule that moved on after the page read it. */
async function assertUnchanged(
  client: Pick<HttpClient, 'operations'>,
  target: ScheduleTarget,
): Promise<void> {
  let now;
  try {
    now = await client.operations['weft.schedules.get']({ scheduleId: target.schedule.id });
  } catch (error) {
    if (error instanceof HttpClientError && error.status === 404)
      throw new StaleScheduleError(target.schedule.id);
    throw error;
  }
  if (now.revision !== target.schedule.revision || now.status !== target.schedule.status) {
    throw new StaleScheduleError(target.schedule.id);
  }
}

/**
 * Skips the run the person saw (`occurrence`, in milliseconds since the epoch), the next or a later
 * one, through the service that owns the schedule. A fire moves neither the revision nor the status,
 * so the server compares the run inside its own write; a skip it refuses because that run is no
 * longer upcoming is raised as a {@link StaleScheduleError}, and the page reads the schedule again.
 */
export async function skipNextTarget(
  client: HttpClient,
  target: ScheduleTarget,
  occurrence: number,
): Promise<void> {
  switch (target.kind.kind) {
    case 'agent-run':
      try {
        await skipNextAgentSchedule(target.schedule.id, target.schedule.revision, occurrence);
      } catch (error) {
        if (isOccurrenceNotNext(error)) throw new StaleScheduleError(target.schedule.id);
        throw error;
      }
      return;
    case 'code':
    case 'workflow-file':
      await assertUnchanged(client, target);
      try {
        await skipNextSchedule(client, target.schedule.id, occurrence);
      } catch (error) {
        if (isWeftFault(error, 'ScheduleOccurrenceNotNextError')) {
          throw new StaleScheduleError(target.schedule.id);
        }
        throw error;
      }
      return;
    case 'unknown':
      return refuse(target, 'skipped');
  }
}

/**
 * Takes back the skip of the run the person saw (`occurrence`), so it starts after all, through
 * the service that owns the schedule. It names the skip the person saw, when that skip has an
 * identity, and only that one is taken back. A run that has passed since the page read it, or that
 * another skip has, is refused by the server, and is raised as a {@link StaleScheduleError}, so the
 * page reads the schedule again.
 *
 * It is sent at once, so that it arrives though the page is left before the answer (COR-3748). An
 * engine schedule is not read again first, as a skip's is: naming the run and its skip is the whole
 * check, and the engine changes nothing for a run that is not skipped.
 */
export async function unskipTarget(
  client: HttpClient,
  target: ScheduleTarget,
  occurrence: number,
): Promise<void> {
  const { id, revision, skipIdentities } = target.schedule;
  const skip = skipIdentities?.find((skipped) => skipped.occurrence === occurrence)?.identity;
  switch (target.kind.kind) {
    case 'agent-run':
      try {
        await unskipAgentSchedule(id, revision, occurrence, skip, { fetch: outlivingFetch });
      } catch (error) {
        if (isOccurrenceNotNext(error) || isSkipChanged(error)) throw new StaleScheduleError(id);
        throw error;
      }
      return;
    case 'code':
    case 'workflow-file':
      try {
        await unskipSchedule(client, id, occurrence, skip);
      } catch (error) {
        if (
          isWeftFault(error, 'ScheduleOccurrenceNotNextError') ||
          isWeftFault(error, 'ScheduleSkipChangedError')
        ) {
          throw new StaleScheduleError(id);
        }
        throw error;
      }
      return;
    case 'unknown':
      return refuse(target, 'unskipped');
  }
}

/** Starts one run of the schedule now, through the service that owns it. */
export async function runNowTarget(
  client: ScheduleControlClient,
  target: ScheduleTarget,
): Promise<RunNowOutcome> {
  switch (target.kind.kind) {
    case 'agent-run':
      return runNowAgentSchedule(target.schedule.id);
    case 'code':
      return runNowSchedule(client, target.schedule.id);
    case 'workflow-file': {
      if (target.kind.file.state !== 'ready')
        throw new Error('The workflow’s file cannot load, so it cannot be started.');
      // A file's schedule has no run-now of its own: the file is started with what its trigger sends.
      const { runId } = await startWorkflowFile(
        target.kind.file.id,
        triggerInput(target.kind.file) ?? {},
        undefined,
      );
      return { outcome: 'started', runId };
    }
    case 'unknown':
      return refuse(target, 'run now');
  }
}

/**
 * The fires a schedule missed. A schedule that runs an agent is read through the Bureau, which
 * checks its owner; any other is read from the engine, which only reads it. Which it is follows from
 * the type it starts, so the read does not wait for the Bureau to say whose the schedule is.
 */
export function missedOf(
  client: ScheduleControlClient,
  schedule: Pick<ScheduleSummary, 'id' | 'workflowType'>,
): Promise<readonly MissedFire[]> {
  return schedule.workflowType === AGENT_RUN_TYPE
    ? listAgentScheduleMissed(schedule.id)
    : listScheduleMissed(client, schedule.id);
}
