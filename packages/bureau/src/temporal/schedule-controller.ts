/**
 * COR-3185: the controller Workflow of a repeating schedule on Temporal. It is Workflow code, so
 * it imports only the Workflow SDK and the schedule contract's names.
 *
 * The controller keeps the schedule's record and takes one step at a time, in its own loop: a tick
 * of the cadence when the next occurrence is due by the Workflow's time, a command a person sent
 * through its Update, the result of an occurrence's start, or the end of a Run it started. Each
 * step is decided by `bureauAdvanceSchedule` with Weft's own schedule code, and the record it
 * returns is committed, to the memo every read describes, before anything it names is started or
 * announced. A due tick is taken before a queued command, and its lateness counts from the
 * occurrence's own time, as Weft's tick waits behind a control's write and counts from the fire
 * time. An Update only queues its command and waits for the loop to answer it, so a command and a
 * tick never interleave: each sees the record the other left.
 *
 * An occurrence's Run is started by `bureauStartScheduledRun` under a command ID derived from the
 * schedule and the occurrence, so a retried start, or one replayed after a lost Worker, answers the
 * Run it already started. The start goes on beside the loop, which answers every command meanwhile,
 * cancel included; only another start waits for it. Under the `skip` overlap policy the controller
 * first reads whether the schedule's current Run has ended, and commits that answer in its history
 * before it starts anything. Each Run it started is watched by `bureauAwaitScheduledRun` until it
 * ends, and each notice a step queues on the record is handed to the Bureau by
 * `bureauRecordScheduleOccurrence`, one at a time and in order, beside the loop, so a Bureau that
 * does not answer holds up no command. A tick whose step fails pauses the schedule, as Weft's timer
 * pauses one.
 * A cancelled schedule keeps its controller, which starts nothing again and answers every later
 * command as Weft answers one to a cancelled schedule.
 *
 * @module temporal/schedule-controller
 */

import {
  allHandlersFinished,
  condition,
  defineUpdate,
  makeContinueAsNewFunc,
  proxyActivities,
  proxyLocalActivities,
  setHandler,
  upsertMemo,
  workflowInfo,
} from '@temporalio/workflow';

import {
  type ScheduleActivities,
  type ScheduleAdvance,
  type ScheduleCommand,
  type ScheduleCommandOutcome,
  type ScheduleControllerStart,
  type ScheduleRecord,
  type ScheduleStep,
  type ScheduledRunEnd,
  type ScheduledRunResult,
  type ScheduledRunStart,
  scheduleCommandUpdate,
  scheduleMemoKey,
  scheduleRecordMemoKey,
} from './schedule-contract';

const commandUpdate = defineUpdate<ScheduleCommandOutcome, [ScheduleCommand]>(
  scheduleCommandUpdate,
);

/**
 * Weft's code runs on the controller's own Worker, from the record and the Workflow's time. A
 * step that keeps failing is given up, so a tick that cannot be taken pauses the schedule and a
 * command that cannot be taken is refused, rather than holding every later one.
 */
const { bureauAdvanceSchedule } = proxyLocalActivities<ScheduleActivities>({
  startToCloseTimeout: '1 minute',
  retry: { maximumAttempts: 5 },
});

/**
 * Reading a Run and announcing an occurrence reach the service and the Bureau, until one answers.
 * Each goes on beside the loop, so no command waits for either.
 */
const { bureauScheduledRunEnded, bureauRecordScheduleOccurrence } =
  proxyActivities<ScheduleActivities>({
    startToCloseTimeout: '1 minute',
    retry: { maximumInterval: '1 minute' },
  });

/**
 * A start retries only a failure that may pass; a refusal of the Run itself ends it as Weft ends
 * the fire, and any other failure is not retried (see `schedule-activities.ts`).
 */
const { bureauStartScheduledRun } = proxyActivities<ScheduleActivities>({
  startToCloseTimeout: '1 minute',
});

/** A Run's end is waited for as long as the Run lasts, by a Worker that heartbeats while it waits. */
const { bureauAwaitScheduledRun } = proxyActivities<ScheduleActivities>({
  startToCloseTimeout: '3650 days',
  heartbeatTimeout: '1 minute',
});

interface PendingCommand {
  readonly command: ScheduleCommand;
  outcome?: ScheduleCommandOutcome;
}

/** The start of an occurrence going on beside the loop, and the command it answers, if any. */
interface InFlightStart {
  readonly start: ScheduledRunStart;
  readonly answers: PendingCommand | undefined;
  result?: ScheduledRunResult;
}

const applied: ScheduleCommandOutcome = { status: 'applied', changed: false };

/** Runs the Temporal controller for a repeating Bureau schedule. */
export async function bureauScheduleController(start: ScheduleControllerStart): Promise<void> {
  const { identity } = start;
  let record = start.record;
  const pending: PendingCommand[] = [];
  setHandler(commandUpdate, async (command) => {
    if (
      'targetRunId' in command &&
      command.targetRunId !== undefined &&
      command.targetRunId !== workflowInfo().runId
    ) {
      return { status: 'refused', message: 'The transition targeted a different controller Run.' };
    }
    const entry: PendingCommand = { command };
    pending.push(entry);
    await condition(() => entry.outcome !== undefined);
    return entry.outcome!;
  });

  /** Commits a record the step returned: the state the next step reads, and the memo reads see. */
  const commit = (next: ScheduleRecord) => {
    if (JSON.stringify(next) === JSON.stringify(record)) return;
    record = next;
    upsertMemo({ [scheduleRecordMemoKey]: record });
  };

  /** Takes one step and commits it, with the notices it queued on the record. */
  const step = async (taken: ScheduleStep): Promise<ScheduleAdvance> => {
    const advanced = await bureauAdvanceSchedule({
      identity,
      record,
      now: Date.now(),
      step: taken,
    });
    commit(advanced.record);
    return advanced;
  };

  /**
   * The notice being handed to the Bureau, beside the loop, oldest first: the `.then` only marks it
   * handed over, and the loop removes it from the record. A Bureau that does not answer holds up
   * only the notices after it.
   */
  let sending: { readonly key: string; handed: boolean } | undefined;
  const send = () => {
    const [notice] = record.notices;
    if (sending !== undefined || notice === undefined) return;
    const flight = { key: notice.key, handed: false };
    sending = flight;
    const handed = () => {
      flight.handed = true;
    };
    // A notice the Bureau refuses for good is dropped, as Weft drops an announcement it cannot make.
    void bureauRecordScheduleOccurrence({
      scope: identity.scope,
      principal: identity.principal,
      scheduleId: identity.scheduleId,
      description: record.schedule.description ?? null,
      notice,
    }).then(handed, handed);
  };

  /** The Runs whose end a watch waits for, and the ends seen and not yet stepped. */
  const watched = new Set<string>();
  const ends: Array<{ readonly runId: string; readonly end: ScheduledRunEnd }> = [];
  const watch = () => {
    for (const { runId } of record.running) {
      if (watched.has(runId)) continue;
      watched.add(runId);
      // The `.then` only records the end; the loop takes it as a step of its own.
      void bureauAwaitScheduledRun({ scope: identity.scope, runId }).then((end) => {
        ends.push({ runId, end });
        return undefined;
      });
    }
  };

  let inFlight: InFlightStart | undefined;
  /**
   * Starts an occurrence's Run beside the loop: under the `skip` policy it first reads whether the
   * schedule's current Run has ended, and skips the occurrence while it runs. The result only marks
   * the start answered; the loop settles it.
   */
  const begin = (run: ScheduledRunStart, answers: PendingCommand | undefined) => {
    const flight: InFlightStart = { start: run, answers };
    inFlight = flight;
    const starting = async (): Promise<ScheduledRunResult> => {
      let blockingEnded = false;
      if (run.blockingRunId !== undefined) {
        blockingEnded = await bureauScheduledRunEnded({
          scope: run.scope,
          runId: run.blockingRunId,
        });
        if (!blockingEnded && run.overlap === 'skip') {
          return { outcome: 'skipped', blockingRunId: run.blockingRunId };
        }
      }
      try {
        return { ...(await bureauStartScheduledRun(run)), blockingEnded };
      } catch (error) {
        // A start refused for good, as an error no retry can pass.
        return { outcome: 'not-started', reason: messageOf(error), blockingEnded };
      }
    };
    void starting().then(
      (result) => {
        flight.result = result;
        return undefined;
      },
      (error: unknown) => {
        flight.result = { outcome: 'not-started', reason: messageOf(error), blockingEnded: false };
        return undefined;
      },
    );
  };

  /** Whether the loop has a step to take besides a tick. */
  const ready = () =>
    pending.some((entry) => !(inFlight !== undefined && entry.command.kind === 'run-now')) ||
    inFlight?.result !== undefined ||
    ends.length > 0 ||
    sending?.handed === true ||
    (sending === undefined && record.notices.length > 0);

  watch();
  for (;;) {
    // A notice the Bureau took is removed from the record, and the next one handed over.
    if (sending?.handed === true) {
      const { key } = sending;
      sending = undefined;
      commit({ ...record, notices: record.notices.filter((notice) => notice.key !== key) });
    }
    send();
    // An occurrence's start that answered is settled first, so its Run is the schedule's current.
    const flight = inFlight;
    if (flight?.result !== undefined) {
      inFlight = undefined;
      const settled = await step({ kind: 'settle', start: flight.start, result: flight.result });
      watch();
      if (flight.answers !== undefined) flight.answers.outcome = settled.outcome ?? applied;
      continue;
    }
    const seenEnd = ends.shift();
    if (seenEnd !== undefined) {
      await step({ kind: 'ended', runId: seenEnd.runId, end: seenEnd.end });
      continue;
    }
    // A due tick is taken before a queued command, and waits only for a start still going on.
    const due = record.schedule.status === 'active' ? record.schedule.nextFireAt : null;
    if (inFlight === undefined && due !== null && Date.now() >= due) {
      let woken: ScheduleAdvance;
      try {
        woken = await step({ kind: 'wake' });
      } catch {
        await pauseAfterFailure();
        continue;
      }
      if (woken.start !== undefined) begin(woken.start, undefined);
      // A tick always moves the next occurrence on; one that did not waits for something else.
      else if (record.schedule.status === 'active' && record.schedule.nextFireAt === due) {
        await condition(ready);
      }
      continue;
    }
    // A command that starts a Run waits for the start going on; every other is answered now.
    const index = pending.findIndex(
      (entry) => !(inFlight !== undefined && entry.command.kind === 'run-now'),
    );
    if (index !== -1) {
      const [entry] = pending.splice(index, 1);
      let taken: ScheduleAdvance;
      try {
        taken = await step({ kind: 'command', command: entry!.command });
      } catch (error) {
        entry!.outcome = { status: 'refused', message: messageOf(error) };
        continue;
      }
      if (taken.start === undefined) entry!.outcome = taken.outcome ?? applied;
      else begin(taken.start, entry);
      continue;
    }
    if (inFlight === undefined && workflowInfo().continueAsNewSuggested && allHandlersFinished()) {
      // The memo every read describes goes with the record, never left to the server to carry.
      await makeContinueAsNewFunc<typeof bureauScheduleController>({
        memo: { [scheduleMemoKey]: identity, [scheduleRecordMemoKey]: record },
      })({ identity, record });
    }
    if (due === null || inFlight !== undefined) {
      await condition(ready);
    } else {
      await condition(ready, Math.max(0, due - Date.now()));
    }
  }

  /** A tick that could not be taken pauses the schedule, as Weft's timer pauses one. */
  async function pauseAfterFailure(): Promise<void> {
    try {
      await step({ kind: 'pause-after-failure' });
    } catch {
      // Weft's code cannot be run at all: the schedule pauses with no next occurrence.
      commit({
        ...record,
        schedule: {
          ...record.schedule,
          status: 'paused',
          revision: record.schedule.revision + 1,
          updatedAt: Date.now(),
          nextFireAt: null,
        },
      });
    }
  }
}

function messageOf(error: unknown): string {
  // A local Activity's failure carries the step's own error as its cause.
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  return cause instanceof Error ? cause.message : String(cause);
}
