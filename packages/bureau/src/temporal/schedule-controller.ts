/**
 * COR-3185: the controller Workflow of a repeating schedule on Temporal. It is Workflow code, so
 * it imports only the Workflow SDK and the schedule contract's names.
 *
 * The controller keeps the schedule's record and takes one step at a time, in its own loop: a
 * command a person sent through its Update, or a tick of the cadence when the next occurrence is
 * due by the Workflow's time. Each step is decided by `bureauAdvanceSchedule` with Weft's own
 * schedule code, and the record it returns is committed, to the memo every read describes, before
 * the Run it names is started. An Update only queues its command and waits for the loop to answer
 * it, so a command and a due occurrence never interleave: each sees the record the other left. An
 * occurrence that came due while a command held the loop counts its lateness from the end of that
 * command, as Weft counts it from the tick that reached it on time and stood aside.
 *
 * A Run is started by `bureauStartScheduledRun` under a command ID derived from the schedule and
 * the occurrence, so a retried start, or one replayed after a lost Worker, answers the Run it
 * already started. Under the `skip` overlap policy the controller first reads whether the
 * schedule's current Run has ended, and commits that answer in its history before it starts
 * anything. A cancelled schedule keeps its controller, which starts nothing again and answers
 * every later command as Weft answers one to a cancelled schedule.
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
  type ScheduleCommand,
  type ScheduleCommandOutcome,
  type ScheduleControllerStart,
  type ScheduleRecord,
  type ScheduleStep,
  type ScheduledRunResult,
  type ScheduledRunStart,
  scheduleCommandUpdate,
  scheduleMemoKey,
  scheduleRecordMemoKey,
} from './schedule-contract';

const commandUpdate = defineUpdate<ScheduleCommandOutcome, [ScheduleCommand]>(
  scheduleCommandUpdate,
);

/** Weft's code runs on the controller's own Worker, from the record and the Workflow's time. */
const { bureauAdvanceSchedule } = proxyLocalActivities<ScheduleActivities>({
  startToCloseTimeout: '1 minute',
});

/** Reading and starting a Run reach the Temporal service, and retry until a Worker answers. */
const { bureauScheduledRunEnded, bureauStartScheduledRun } = proxyActivities<ScheduleActivities>({
  startToCloseTimeout: '1 minute',
});

interface PendingCommand {
  readonly command: ScheduleCommand;
  outcome?: ScheduleCommandOutcome;
}

export async function bureauScheduleController(start: ScheduleControllerStart): Promise<void> {
  const { identity } = start;
  let record = start.record;
  const pending: PendingCommand[] = [];
  setHandler(commandUpdate, async (command) => {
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

  const startRun = async (run: ScheduledRunStart): Promise<ScheduledRunResult> => {
    let blockingEnded = false;
    if (run.blockingRunId !== undefined) {
      blockingEnded = await bureauScheduledRunEnded({ scope: run.scope, runId: run.blockingRunId });
      if (!blockingEnded && run.overlap === 'skip') {
        return { outcome: 'skipped', blockingRunId: run.blockingRunId };
      }
    }
    try {
      return { ...(await bureauStartScheduledRun(run)), blockingEnded };
    } catch (error) {
      // A start the Activity refused for good, as a definition its Worker cannot run.
      const reason = error instanceof Error ? error.message : String(error);
      return { outcome: 'not-started', reason, blockingEnded };
    }
  };

  const step = async (taken: ScheduleStep): Promise<ScheduleCommandOutcome | undefined> => {
    const advanced = await bureauAdvanceSchedule({
      identity,
      record,
      now: Date.now(),
      step: taken,
    });
    commit(advanced.record);
    if (advanced.start === undefined) return advanced.outcome;
    const result = await startRun(advanced.start);
    const settled = await bureauAdvanceSchedule({
      identity,
      record,
      now: Date.now(),
      step: { kind: 'settle', start: advanced.start, result },
    });
    commit(settled.record);
    return settled.outcome ?? advanced.outcome;
  };

  /**
   * When the loop began the commands it has taken since it last waited, and when the last of them
   * ended. An occurrence that came due after the first began was reached on time and held by
   * them; one already due when they began, as after a Worker outage, was not.
   */
  let busySince: number | undefined;
  let busyUntil = 0;
  for (;;) {
    const entry = pending[0];
    if (entry !== undefined) {
      busySince ??= Date.now();
      entry.outcome = (await step({ kind: 'command', command: entry.command })) ?? {
        status: 'applied',
        changed: false,
      };
      pending.shift();
      busyUntil = Date.now();
      continue;
    }
    const due = record.schedule.status === 'active' ? record.schedule.nextFireAt : null;
    if (due !== null && Date.now() >= due) {
      const held = busySince !== undefined && busySince <= due;
      busySince = undefined;
      await step({ kind: 'wake', lateSince: held ? Math.max(due, busyUntil) : due });
      // A tick always moves the next occurrence on; one that did not waits for a command.
      if (record.schedule.status === 'active' && record.schedule.nextFireAt === due) {
        await condition(() => pending.length > 0);
      }
      continue;
    }
    if (workflowInfo().continueAsNewSuggested && allHandlersFinished()) {
      // The memo every read describes goes with the record, never left to the server to carry.
      await makeContinueAsNewFunc<typeof bureauScheduleController>({
        memo: { [scheduleMemoKey]: identity, [scheduleRecordMemoKey]: record },
      })({ identity, record });
    }
    busySince = undefined;
    if (due === null) {
      await condition(() => pending.length > 0);
    } else {
      await condition(() => pending.length > 0, due - Date.now());
    }
  }
}
