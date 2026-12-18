/**
 * COR-3185: the contract of a repeating schedule on Temporal, between the driver, the schedule
 * controller Workflow and its Activities.
 *
 * A schedule is a controller Workflow (`bureauScheduleController`) whose state is the schedule's
 * record: Weft's own `ScheduleState`, so `bureau.schedules` reads it as it reads a Weft schedule,
 * with the missed-occurrence rows Weft keeps beside it. Every change to the record is made by
 * Weft's own schedule code in the `bureauAdvanceSchedule` Activity, fed the Workflow's time, and
 * each occurrence's Run is started by `bureauStartScheduledRun` under a command ID derived from the
 * schedule and the occurrence, so a retry answers the Run it started.
 *
 * @module temporal/schedule-contract
 */

import type { SessionInputPayload } from '@lostgradient/operative';
import type { ScheduleMissedFire, ScheduleState, ScheduleTriggerResult } from '@lostgradient/weft';

import type { TemporalAgentDefinition } from './contract';

/** The Workflow type of a schedule's controller. A Worker from before schedules registers none. */
export const scheduleControllerWorkflowName = 'bureauScheduleController';
/** The Update a controller applies a {@link ScheduleCommand} through, one at a time. */
export const scheduleCommandUpdate = 'bureau/schedule/command';
/** The memo key a controller's {@link ScheduleControllerIdentity} is kept under. */
export const scheduleMemoKey = 'bureauSchedule';
/**
 * The memo key a controller keeps its {@link ScheduleRecord} under, rewritten with each change, so
 * a schedule is read by describing its Workflow, with no Worker running.
 */
export const scheduleRecordMemoKey = 'bureauScheduleRecord';

/** What a controller's memo says of it, so a schedule and its owner are found without a Worker. */
export interface ScheduleControllerIdentity {
  readonly version: 1;
  /** The Bureau the schedule belongs to. */
  readonly scope: string;
  /** The schedule's owner of record. */
  readonly principal: string;
  /** The schedule's ID, which `bureau.schedules` names it by. */
  readonly scheduleId: string;
}

/**
 * The run each occurrence of a schedule starts, kept as the Weft record's `input` as a Weft agent
 * schedule keeps its `ScheduledAgentRunInput`.
 */
export interface TemporalScheduledRun {
  readonly agentName: string;
  readonly input: SessionInputPayload;
  readonly scheduleId: string;
  readonly principal: string;
  /** The context every occurrence continues; absent when each occurrence is a session of its own. */
  readonly sessionId?: string | undefined;
  /**
   * The schedule continues a chat its first occurrence makes: until then it names no `sessionId`,
   * and the first occurrence's session becomes it.
   */
  readonly continueChat?: true | undefined;
  /** The agent's definition, pinned when the schedule named the agent. */
  readonly definition: TemporalAgentDefinition;
}

/** A schedule's state: Weft's record of it and the missed-occurrence rows Weft keeps beside one. */
export interface ScheduleRecord {
  readonly schedule: ScheduleState & { readonly input: TemporalScheduledRun };
  /** The occurrences the schedule missed, oldest first, at most Weft's limit. */
  readonly missed: readonly ScheduleMissedFire[];
  /** How many runs a person started now, which names the next one's command. */
  readonly manualRuns: number;
  /** The poll interval Weft's late limit is read from: an occurrence reached later is missed. */
  readonly pollIntervalMilliseconds: number;
  /** The task queue each occurrence's Run is started on. */
  readonly taskQueue: string;
}

/** What a controller starts from: its identity and the schedule as created. */
export interface ScheduleControllerStart {
  readonly identity: ScheduleControllerIdentity;
  readonly record: ScheduleRecord;
}

/** A change a person makes to a schedule, which the controller applies with Weft's code. */
export type ScheduleCommand =
  | {
      readonly kind: 'pause' | 'resume' | 'cancel';
      readonly expectedRevision?: number | undefined;
    }
  | {
      readonly kind: 'update';
      /** Weft's cadence text, as `toScheduleSpec` reads `DurableScheduleUpdate.spec`. */
      readonly spec: string;
      readonly description?: string | undefined;
      readonly overlap?: 'skip' | 'allow' | undefined;
      readonly timeZone?: string | undefined;
      /** The run each occurrence starts from now on, when the update changes it. */
      readonly run?: TemporalScheduledRun | undefined;
      readonly expectedRevision?: number | undefined;
    }
  | {
      readonly kind: 'skip';
      readonly occurrence?: number | undefined;
      readonly expectedRevision?: number | undefined;
    }
  | {
      readonly kind: 'unskip';
      readonly occurrence: number;
      readonly expectedRevision?: number | undefined;
    }
  | { readonly kind: 'run-now' };

/**
 * What a command did, as data: the driver raises Weft's own error for each refusal, so a caller
 * reads the same error class and message as on Weft.
 */
export type ScheduleCommandOutcome =
  | {
      readonly status: 'applied';
      /** Whether the command changed the schedule, so the change is recorded, as on Weft. */
      readonly changed: boolean;
      readonly trigger?: ScheduleTriggerResult | undefined;
    }
  | { readonly status: 'stale-revision'; readonly expected: number; readonly current: number }
  | { readonly status: 'not-next'; readonly occurrence: number; readonly next: number }
  | { readonly status: 'refused'; readonly message: string };

/** One occurrence's Run for `bureauStartScheduledRun` to start. */
export interface ScheduledRunStart {
  readonly scope: string;
  readonly taskQueue: string;
  readonly scheduleId: string;
  readonly principal: string;
  /** The command the Run is started under, derived from the schedule and the occurrence. */
  readonly commandId: string;
  readonly run: TemporalScheduledRun;
  /** The cadence instant the Run is for; absent for a run a person started now. */
  readonly occurrence?: number | undefined;
  readonly overlap: 'skip' | 'allow' | 'queue' | 'cancel-running';
  /** The schedule's current Run, which blocks this one under `skip` while it runs. */
  readonly blockingRunId?: string | undefined;
}

/** What `bureauStartScheduledRun` did with an occurrence. */
export type ScheduledRunResult =
  | {
      readonly outcome: 'started';
      readonly runId: string;
      readonly sessionId: string;
      /** The blocking Run had ended, so the schedule no longer has a current Run before this one. */
      readonly blockingEnded: boolean;
    }
  | { readonly outcome: 'skipped'; readonly blockingRunId: string }
  /** The Run could not be started: its agent or its context is gone, or the start was refused. */
  | {
      readonly outcome: 'not-started';
      readonly reason: string;
      readonly blockingEnded: boolean;
    };

/** One step of a controller, which `bureauAdvanceSchedule` takes with Weft's code. */
export type ScheduleStep =
  | { readonly kind: 'command'; readonly command: ScheduleCommand }
  | {
      readonly kind: 'wake';
      /**
       * When the controller was first free to take the occurrence: its due time, or the end of the
       * step that held the controller past it. Lateness counts from here, as Weft counts it from
       * the tick that reached the occurrence on time and stood aside.
       */
      readonly lateSince: number;
    }
  | {
      readonly kind: 'settle';
      readonly start: ScheduledRunStart;
      readonly result: ScheduledRunResult;
    };

/** What `bureauAdvanceSchedule` is asked: the record, the Workflow's time, and the step. */
export interface ScheduleAdvanceRequest {
  readonly identity: ScheduleControllerIdentity;
  readonly record: ScheduleRecord;
  /** The Workflow's own time, never the Worker's clock, so a retry decides the same. */
  readonly now: number;
  readonly step: ScheduleStep;
}

/** The record after a step, what a command did, and the Run to start next, if any. */
export interface ScheduleAdvance {
  readonly record: ScheduleRecord;
  readonly outcome?: ScheduleCommandOutcome | undefined;
  readonly start?: ScheduledRunStart | undefined;
}

/** The Activities of a schedule controller. A Worker from before schedules registers neither. */
export interface ScheduleActivities {
  /**
   * Takes one step of a schedule with Weft's own schedule code: applies a command, accounts for
   * the occurrences due at the Workflow's time (starting one, or recording what was missed), or
   * records what an occurrence's start did. It starts nothing and reads no clock, so a retry
   * answers the same.
   */
  bureauAdvanceSchedule(request: ScheduleAdvanceRequest): Promise<ScheduleAdvance>;
  /**
   * Whether the schedule's current Run has ended, read before an occurrence starts so the
   * controller commits its overlap decision before it starts anything. A Run that cannot be found
   * has ended.
   */
  bureauScheduledRunEnded(request: ScheduledRunRead): Promise<boolean>;
  /**
   * Starts one occurrence's Run as `bureau.execution.start` does, under the occurrence's command
   * ID. A retry finds the Run its command started and answers it, so an occurrence starts once.
   */
  bureauStartScheduledRun(request: ScheduledRunStart): Promise<ScheduledRunStarted>;
}

/** The Run `bureauScheduledRunEnded` reads. */
export interface ScheduledRunRead {
  readonly scope: string;
  /** The Run's reference, `<Workflow ID>@<Run ID>`. */
  readonly runId: string;
}

/** What `bureauStartScheduledRun` did: the Run it started, or why it started none. */
export type ScheduledRunStarted =
  | { readonly outcome: 'started'; readonly runId: string; readonly sessionId: string }
  | { readonly outcome: 'not-started'; readonly reason: string };
