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
/** An inert, durable reservation for a schedule whose start was never observed. */
export const scheduleRefusalWorkflowName = 'bureauScheduleRefusal';
export const scheduleRefusalMemoKey = 'bureauScheduleRefusal';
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
  /**
   * The command the chat's first Run is started under, so the chat's session ID is known when the
   * chat is asked for, as Weft names it then. Present with `continueChat`.
   */
  readonly chatCommandId?: string | undefined;
  /** The original agent of a chat retained through an internal saved-agent rename. */
  readonly renamedSessionAgentName?: string | undefined;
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
  /**
   * The Runs this schedule started whose end the controller has not yet seen, each with the
   * occurrence it was started for, so a controller continued as new, or replayed on another
   * Worker, watches each until it ends and records how it ended once.
   */
  readonly running: readonly ScheduleWatchedRun[];
  /**
   * The keys of the pause, resume and cancel commands that changed this schedule, newest last, at
   * most {@link SCHEDULE_TRANSITION_KEY_LIMIT}: the Bureau records a transition whose key is here,
   * and only such a one, when it finds the transition's record pending after a restart.
   */
  readonly transitions: readonly string[];
  /**
   * What happened to the schedule's occurrences that the Bureau has not yet been told, oldest
   * first, at most {@link SCHEDULE_NOTICE_LIMIT}: the controller hands them over one at a time,
   * beside its loop, so a Bureau that does not answer holds up no command.
   */
  readonly notices: readonly ScheduleOccurrenceNotice[];
}

/** How many applied transition keys a controller keeps, so its record stays bounded. */
export const SCHEDULE_TRANSITION_KEY_LIMIT = 64;

/** How many notices a controller keeps for a Bureau that does not answer; older ones are dropped. */
export const SCHEDULE_NOTICE_LIMIT = 256;

/** A Run a schedule started and has not yet seen end. */
interface ScheduleWatchedRun {
  /** The Run's reference, `<Workflow ID>@<Run ID>`. */
  readonly runId: string;
  /** The session the Run is, or continues. */
  readonly sessionId: string;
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
      /**
       * The key of the record the Bureau wrote for this transition before it asked, which the
       * controller keeps when the command changes the schedule (see `ScheduleRecord.transitions`).
       */
      readonly transitionKey?: string | undefined;
      readonly targetRunId?: string | undefined;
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
      /** The identity the skip gets, made by the caller because a Workflow cannot make one up. */
      readonly skipIdentity?: string | undefined;
      readonly expectedRevision?: number | undefined;
    }
  | {
      readonly kind: 'unskip';
      readonly occurrence: number;
      /** The identity of the skip to take back; without one, whichever skip the run has. */
      readonly skipIdentity?: string | undefined;
      readonly expectedRevision?: number | undefined;
    }
  | { readonly kind: 'run-now' }
  /** Answers whether the controller applied the transition `key`, changing nothing. */
  | { readonly kind: 'transition-applied'; readonly key: string };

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
  | { readonly status: 'skip-changed'; readonly occurrence: number }
  | { readonly status: 'refused'; readonly message: string };

/** One occurrence's Run for `bureauStartScheduledRun` to start. */
export interface ScheduledRunStart {
  readonly scope: string;
  readonly taskQueue: string;
  readonly scheduleId: string;
  readonly principal: string;
  /** The command the Run is started under, derived from the schedule and the occurrence. */
  readonly commandId: string;
  /**
   * What names this start among the schedule's: its occurrence, or `manual/<count>` for a run a
   * person started now. The notices of the start are keyed by it, so each is recorded once.
   */
  readonly slot: string;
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
      /**
       * The Run fails at once with Weft's reason, as its agent or its context refused it: it is
       * the occurrence's failed Run, and makes no chat.
       */
      readonly unstartable?: boolean | undefined;
    }
  | { readonly outcome: 'skipped'; readonly blockingRunId: string }
  /** The Run could not be started: its agent or its context is gone, or the start was refused. */
  | {
      readonly outcome: 'not-started';
      readonly reason: string;
      readonly blockingEnded: boolean;
    };

/** How a Run a schedule started ended, as Weft's terminal events tell it. */
export type ScheduledRunEnd = 'completed' | 'failed' | 'canceled';

/** One step of a controller, which `bureauAdvanceSchedule` takes with Weft's code. */
export type ScheduleStep =
  | { readonly kind: 'command'; readonly command: ScheduleCommand }
  /** A tick of the cadence; lateness counts from the occurrence's own time, as on Weft. */
  | { readonly kind: 'wake' }
  | {
      readonly kind: 'settle';
      readonly start: ScheduledRunStart;
      readonly result: ScheduledRunResult;
    }
  /** A Run the schedule started has ended. */
  | { readonly kind: 'ended'; readonly runId: string; readonly end: ScheduledRunEnd }
  /**
   * A tick failed to be taken: the schedule pauses at its next occurrence after `now`, as Weft's
   * timer pauses a schedule whose tick throws.
   */
  | { readonly kind: 'pause-after-failure' };

/**
 * Something that happened to a schedule's occurrence, which the Bureau announces as Weft's engine
 * announces it: `schedule.attempted`, `schedule.skipped`, `schedule.missed` with its `missed-runs`
 * tick, a fire's `came-due` tick and `schedule.fired` audit entry, and `schedule.completed` or
 * `schedule.failed`. Each carries the key it is recorded under once.
 */
export type ScheduleOccurrenceNotice =
  | { readonly kind: 'attempted'; readonly key: string; readonly occurrence?: number | undefined }
  | {
      readonly kind: 'skipped';
      readonly key: string;
      readonly policy: ScheduleState['overlap'];
      readonly occurrence?: number | undefined;
      readonly blockingRunId: string;
    }
  | {
      readonly kind: 'missed';
      readonly key: string;
      readonly reason: ScheduleMissedFire['reason'];
      readonly count: number;
      readonly windowStart: number;
      readonly windowEnd: number;
    }
  | {
      readonly kind: 'fired';
      readonly key: string;
      readonly runId: string;
      readonly sessionId: string;
      readonly agentName: string;
      readonly message: string;
      readonly manual: boolean;
    }
  | {
      readonly kind: 'ended';
      readonly key: string;
      readonly runId: string;
      readonly end: ScheduledRunEnd;
    };

/** What `bureauRecordScheduleOccurrence` hands the Bureau: the schedule and what happened to it. */
export interface ScheduleOccurrenceRecord {
  /** The Bureau scope that owns the schedule. */
  readonly scope: string;
  /** The schedule's owner of record. */
  readonly principal: string;
  /** The repeating schedule's identifier. */
  readonly scheduleId: string;
  /** The schedule's description, which its ticks name it by, or `null`. */
  readonly description: string | null;
  /** The occurrence notice to record. */
  readonly notice: ScheduleOccurrenceNotice;
}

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
  /** What the step did that the Bureau announces, in the order Weft announces it. */
  readonly notices?: readonly ScheduleOccurrenceNotice[] | undefined;
}

/** The Activities of a schedule controller. A Worker from before schedules registers none. */
export interface ScheduleActivities {
  /**
   * Takes one step of a schedule with Weft's own schedule code: applies a command, accounts for
   * the occurrences due at the Workflow's time (starting one, or recording what was missed), or
   * records what an occurrence's start did. It starts nothing and reads no clock, so a retry
   * answers the same.
   */
  bureauAdvanceSchedule(request: ScheduleAdvanceRequest): Promise<ScheduleAdvance>;
  /**
   * Waits for a Run the schedule started to end, heartbeating meanwhile, and answers how it ended.
   * A Worker that stops while it waits leaves the wait to another Worker's retry.
   */
  bureauAwaitScheduledRun(request: ScheduledRunRead): Promise<ScheduledRunEnd>;
  /**
   * Hands the Bureau one notice of an occurrence, which it records once under the notice's key.
   * Only a Worker given `schedules.record` registers it.
   */
  bureauRecordScheduleOccurrence(record: ScheduleOccurrenceRecord): Promise<void>;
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

/** The Run `bureauScheduledRunEnded` and `bureauAwaitScheduledRun` read. */
interface ScheduledRunRead {
  readonly scope: string;
  /** The Run's reference, `<Workflow ID>@<Run ID>`. */
  readonly runId: string;
}

/**
 * The Run `bureauStartScheduledRun` started: a session Run, or one that fails at once with Weft's
 * reason when the occurrence's agent or context refused it. A start it cannot confirm it retries.
 */
interface ScheduledRunStarted {
  readonly outcome: 'started';
  readonly runId: string;
  readonly sessionId: string;
  readonly unstartable: boolean;
}
