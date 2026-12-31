/**
 * The runs a schedule missed, as Runs lists them: one collapsed row per schedule, last among the
 * runs of the day the misses were logged, that says how many runs were missed since when and opens
 * onto each missed occurrence. The occurrences are not runs (nothing ran), so they are plain lines
 * with no row or link of their own, and the row ends with a link to the schedule.
 *
 * A miss is still news while the schedule has not fired after it, as Health's attention list reads
 * it (`packages/bureau/src/attention-feed.ts`). The schedules (`bureau.schedules.list`) say which
 * missed fires at all, and `bureau.schedules.missed` lists each one's occurrences. A caller who may
 * not read schedules sees no missed row; the runs list never fails for it.
 */
import { SCHEDULE_COPY } from '~/src/application/copy/schedules.ts';
import { TASK_COPY } from '~/src/application/copy/tasks.ts';
import {
  listAgentScheduleMissed,
  listBureauSchedules,
  type BureauSchedule,
  type MissedFire,
} from '~/src/lib/bureau-schedules.ts';
import { clockTime } from '~/src/lib/format/clock.ts';
import { scheduleDetailPath } from '~/src/lib/router.svelte.ts';
import { workflowTypeName } from '~/src/lib/workflow-type-name.ts';
import type { ScheduleCadence } from '~/src/routes/schedules/cadence.ts';
import { cadenceText } from '~/src/routes/schedules/schedule-cadence-text.ts';
import { cadenceClauseOf } from './run-schedule-cadence.ts';

/** The runs one schedule missed since it last fired. */
export type MissedRuns = {
  /** The schedule that missed them. */
  readonly scheduleId: string;
  /** The schedule's name, which titles the row. */
  readonly title: string;
  /** The agent the schedule runs, or `null` when it names none. */
  readonly agentName: string | null;
  /** The schedule's cadence in its own zone and the viewer's: "Every day at 3:00 AM (9:00 AM UTC)". */
  readonly cadence: string;
  /** How many runs it missed. */
  readonly count: number;
  /** The first missed occurrence, in epoch milliseconds. */
  readonly since: number;
  /** When the last of the misses was logged, in epoch milliseconds: where the row sits in the list. */
  readonly loggedAt: number;
  /** Each missed occurrence, newest first, in epoch milliseconds. */
  readonly occurrences: readonly number[];
  /** The schedule's page. */
  readonly schedulePath: string;
};

/** A schedule's cadence as `cadenceText` reads it, from the Bureau's view of the schedule. */
function cadenceOf(schedule: BureauSchedule): ScheduleCadence {
  return {
    ...(schedule.cronExpression === null ? {} : { cronExpression: schedule.cronExpression }),
    ...(schedule.intervalMs === null ? {} : { intervalMs: schedule.intervalMs }),
    timeZone: schedule.timeZone,
  };
}

/**
 * The runs `schedule` missed since it last fired, from the misses it recorded, or `null` when every
 * miss is older than its last fire. `now` stands in for the clock the cadence is read from.
 */
export function missedRunsOf(
  schedule: BureauSchedule,
  missed: readonly MissedFire[],
  now: number,
): MissedRuns | null {
  const lastFire = schedule.lastFireAt === null ? Number.NaN : Date.parse(schedule.lastFireAt);
  const lastFireAt = Number.isNaN(lastFire) ? Number.NEGATIVE_INFINITY : lastFire;
  const open = missed
    .filter((row) => row.occurrence > lastFireAt)
    .toSorted((left, right) => right.occurrence - left.occurrence);
  const oldest = open.at(-1);
  if (oldest === undefined) return null;
  return {
    scheduleId: schedule.id,
    title: schedule.description ?? TASK_COPY.list.missed.untitled,
    agentName: schedule.agentName,
    cadence: cadenceText(cadenceOf(schedule), now).full,
    count: open.reduce((total, row) => total + row.count, 0),
    since: oldest.occurrence,
    loggedAt: Math.max(...open.map((row) => row.recordedAt)),
    occurrences: open.map((row) => row.occurrence),
    schedulePath: scheduleDetailPath(schedule.id),
  };
}

/** What Runs reads of the schedules: the name of each, and the runs each missed. */
export type RunSchedules = {
  /** Each schedule's name, by its identifier, which titles the runs its fires started. */
  readonly names: ReadonlyMap<string, string>;
  /** Every schedule's missed runs, newest logged first. */
  readonly missed: readonly MissedRuns[];
  /**
   * When each schedule runs, by its identifier, as a run's row says it in the viewer's time:
   * "every day at 3:00 AM" (row 53l).
   */
  readonly cadences?: ReadonlyMap<string, string>;
  /**
   * What holds each held schedule from starting, by its identifier: the workflow whose file cannot
   * load, as a due run's row says it ("Order refund can’t load", row 10h), or what is wrong with its
   * chat ("Its chat was deleted").
   */
  readonly blockers?: ReadonlyMap<string, string>;
};

/**
 * The schedules' names and their missed runs. Only a schedule that says it missed a fire is asked
 * for its misses, and one whose misses cannot be read is left out rather than hiding the rest.
 */
export async function readRunSchedules(
  options: { readonly signal?: AbortSignal; readonly now?: number } = {},
): Promise<RunSchedules> {
  const request = options.signal === undefined ? {} : { signal: options.signal };
  const now = options.now ?? Date.now();
  const schedules = await listBureauSchedules(request);
  const names = new Map<string, string>();
  const cadences = new Map<string, string>();
  const blockers = new Map<string, string>();
  for (const schedule of schedules) {
    if (schedule.description !== null) names.set(schedule.id, schedule.description);
    cadences.set(schedule.id, cadenceClauseOf(schedule, undefined, { scheduleZone: false }));
    if (schedule.blocker !== null) {
      blockers.set(
        schedule.id,
        schedule.blocker.kind === 'workflow-cannot-load'
          ? TASK_COPY.list.holds.cannotLoad(workflowTypeName(schedule.blocker.workflow))
          : SCHEDULE_COPY.chatCauses[schedule.blocker.kind],
      );
    }
  }
  const missing = schedules.filter(
    (schedule) => schedule.status !== 'cancelled' && (schedule.missedFireCount ?? 0) > 0,
  );
  const answers = await Promise.allSettled(
    missing.map((schedule) => listAgentScheduleMissed(schedule.id, request)),
  );
  const missed = missing
    .flatMap((schedule, index) => {
      const answer = answers[index];
      if (answer?.status !== 'fulfilled') return [];
      const runs = missedRunsOf(schedule, answer.value, now);
      return runs === null ? [] : [runs];
    })
    .toSorted((left, right) => right.loggedAt - left.loggedAt);
  return { names, missed, cadences, blockers };
}

/** The day a missed row's time column shows: "Oct 30". */
export function missedDay(at: number, zone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: zone,
  }).format(at);
}

/** One missed occurrence, as a line under the expanded row: "Mon, Nov 2, 3:00 AM". */
export function occurrenceWords(at: number, zone: string): string {
  const day = new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: zone,
  }).format(at);
  return `${day}${TASK_COPY.list.separator}${clockTime(at, zone)}`;
}

/**
 * The facts of the missed row's second line: "Schedule", "Assistant", and, where the row has room,
 * "Every day at 3:00 AM (9:00 AM UTC)". The status column says how many runs were missed and the
 * time says since when, so the line repeats neither. The schedule's own zone stays in the cadence.
 */
export function missedFacts(
  missed: MissedRuns,
  agentLabel: (agentName: string) => string,
  cadence: boolean,
): readonly string[] {
  return [
    TASK_COPY.list.kinds.schedule,
    ...(missed.agentName === null ? [] : [agentLabel(missed.agentName)]),
    ...(cadence ? [missed.cadence] : []),
  ];
}
