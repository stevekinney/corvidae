/**
 * When a schedule runs, as the end of the sentence a run's Started by says it in (COR-2424, row
 * 55i): "every day at 3:00 AM (9:00 AM UTC)", the timetable in the viewer's time with the schedule's
 * own zone in parentheses. Said by the same words Home uses for a schedule's cadence. A run's row
 * in Runs says the viewer's clock only ("every day at 3:00 AM", row 53l).
 */
import type { BureauSchedule } from '~/src/lib/bureau-schedules.ts';
import { clockTime, viewerTimeZone } from '~/src/lib/format/clock.ts';
import { viewerCadence } from '~/src/routes/home/home-rows.ts';

function shortZone(at: number, zone: string): string {
  return (
    new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' })
      .formatToParts(at)
      .find((part) => part.type === 'timeZoneName')?.value ?? zone
  );
}

/** The schedule's cadence as a clause that follows its name: the first letter in lower case. */
export function cadenceClauseOf(
  schedule: Pick<BureauSchedule, 'cronExpression' | 'intervalMs' | 'timeZone' | 'nextFireAt'>,
  zone: string = viewerTimeZone(),
  options: { readonly scheduleZone?: boolean } = {},
): string {
  const text = viewerCadence(schedule, zone, options);
  return `${text.charAt(0).toLowerCase()}${text.slice(1)}`;
}

/**
 * The actual scheduled occurrence that started a run, in the viewer's time and, when different,
 * the schedule's own zone: "at 4:00 AM (9:00 AM UTC)". Unlike the recurrence sentence this
 * describes a durable event, so it always derives from the run's timestamp.
 */
export function occurrenceClauseOf(
  at: number,
  schedule: Pick<BureauSchedule, 'timeZone'>,
  zone: string = viewerTimeZone(),
): string {
  const viewer = `at ${clockTime(at, zone)}`;
  if (zone === schedule.timeZone) return viewer;
  return `${viewer} (${clockTime(at, schedule.timeZone)} ${shortZone(at, schedule.timeZone)})`;
}
