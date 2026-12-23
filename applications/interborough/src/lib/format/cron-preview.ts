/**
 * `computeNextFires` — the callback injected into Cinder's `ScheduleBuilder`
 * (plan §7.1/§7.2 C3, `design/README.md` "ScheduleBuilder"). Split out of
 * `./index.ts` (T1.6 integration fix, reported per PROJECT-BRIEF's "small
 * integration bugs in `src/lib/**`" allowance): `./index.ts`'s generic
 * formatters (`truncateId`/`formatDuration`/`formatBytes`/
 * `formatRelativeTime`) are imported eagerly by the shell chrome
 * (`src/application/shell/notification-bell.svelte`'s relative-time column), and
 * bundling the cron calculation into that same file pulled the whole cron
 * dependency into the app's eager entry chunk for every consumer of any
 * formatter, not just Schedule-domain ones — a measured +31 KB gzip
 * (77.7→108.6 KB) on the production entry bundle. Import `computeNextFires`
 * from this module directly; `./index.ts` no longer re-exports it, so that
 * coupling can't reappear silently.
 */
import {
  formatTimeOfDay,
  keepMeridiemAttached,
  type ScheduleFire,
  type ScheduleIntervalUnit,
  type ScheduleValue,
} from '@lostgradient/cinder';
import { getNextCronOccurrence } from '@lostgradient/weft/client';

import { storableInterval } from '../storable-schedule.ts';
import { zoneLabel } from './clock.ts';

const MINUTE_MS = 60_000;

/**
 * The next `count` fires of a 5-field cron expression (minute hour
 * day-of-month month day-of-week — the field order `ScheduleValue`'s `cron`
 * mode documents), strictly after `from`. It is Weft's own calculation
 * (`getNextCronOccurrence`, the one the scheduler runs), so the preview names
 * the instants the engine will fire at: a time inside a daylight-saving gap
 * is skipped rather than shifted forward, and a repeated hour fires once.
 * Malformed expressions or out-of-range field values throw synchronously;
 * that throw is intentionally left to propagate rather than swallowed, so an
 * invalid schedule fails loudly instead of silently previewing zero fires.
 */
function nextCronFires(
  expression: string,
  timeZone: string,
  count: number,
  from: Date,
): readonly Date[] {
  const fires: Date[] = [];
  let cursor = from.getTime();
  for (let index = 0; index < count; index += 1) {
    cursor = getNextCronOccurrence(expression, cursor, { timeZone });
    fires.push(new Date(cursor));
  }
  return fires;
}

function nextIntervalFires(
  { count: every, unit }: { readonly count: number; readonly unit: ScheduleIntervalUnit },
  count: number,
  from: Date,
): readonly Date[] {
  const unitMs: Record<ScheduleIntervalUnit, number> = {
    minutes: MINUTE_MS,
    hours: 60 * MINUTE_MS,
  };
  const stepMs = every * unitMs[unit];

  const fires: Date[] = [];
  let next = from.getTime() + stepMs;
  for (let index = 0; index < count; index += 1) {
    fires.push(new Date(next));
    next += stepMs;
  }
  return fires;
}

/**
 * Formats a fire on the requested clock:
 * "Tue Nov 3, 9:00 AM", the weekday, month and day without a comma between them and the hour
 * without a leading zero (rows 74e and 74q).
 */
function fireLabelFormatter(
  timeZone: string,
  zone: boolean,
): { timeZone: string; format(date: Date): string } {
  const day = new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone,
  });
  // With `zone`, the time names the schedule's zone as the builder's row draws it: "11:00 AM CST".
  const time = new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
    ...(zone ? { timeZoneName: 'short' as const } : {}),
  });
  return {
    timeZone: day.resolvedOptions().timeZone,
    format: (date) =>
      `${day
        .formatToParts(date)
        .filter((part) => part.type !== 'literal')
        .map((part) => part.value)
        .join(' ')}, ${keepMeridiemAttached(time.format(date))}`,
  };
}

/**
 * The `computeNextFires` callback injected into Cinder's `ScheduleBuilder`
 * (plan §7.1/§7.2 C3). Signature takes an optional `from` (defaulting to
 * `new Date()`) so it can be passed straight through as
 * `ScheduleBuilderProps['computeNextFires']`, which only ever calls it with
 * `(value, count)`. A cron's field parsing and time zone handling are
 * Weft's, in the value's `timeZone`, and it throws on a malformed
 * expression or an out-of-range field; an interval is a plain fixed-step walk
 * and trusts `count` to be the positive integer `ScheduleValue` documents.
 * Labels are formatted in the value's zone. `options.zone` names that zone after a cron's time
 * ("Fri Nov 6, 11:00 AM CST", the workflow builder's row 65q); an interval counts elapsed time, so
 * its fires name none. A form can name the viewer's zone in `options.previewTimeZone` to put its
 * clock first and show the schedule's time and zone in parentheses when they differ (rows 74s, 75f).
 */
export function computeNextFires(
  value: ScheduleValue,
  count: number,
  from: Date = new Date(),
  options: { readonly zone?: boolean; readonly previewTimeZone?: string | undefined } = {},
): ScheduleFire[] {
  const dates =
    'cron' in value
      ? nextCronFires(value.cron, value.timeZone, count, from)
      : nextIntervalFires(storableInterval(value), count, from);

  const timeZone = 'cron' in value ? (options.previewTimeZone ?? value.timeZone) : value.timeZone;
  const formatter = fireLabelFormatter(timeZone, options.zone === true && 'cron' in value);
  const scheduleZone = { timeZone: value.timeZone };
  const showScheduleTime =
    timeZone !== value.timeZone &&
    formatter.timeZone !==
      new Intl.DateTimeFormat(undefined, scheduleZone).resolvedOptions().timeZone;

  return dates.map((date) => {
    const local = formatter.format(date);
    const label = showScheduleTime
      ? `${local} (${formatTimeOfDay(date, scheduleZone)} ${zoneLabel(date.getTime(), value.timeZone).replace(/ time$/, '')})`
      : local;
    return { id: date.toISOString(), label };
  });
}
