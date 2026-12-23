import {
  addDays,
  parseIsoDate,
  toIsoDate,
} from '@lostgradient/foundation/_internal/calendar-date.ts';
import { instantAt, wallClockAt } from '@lostgradient/foundation/_internal/zoned-time.ts';
import type { EventCalendarEvent } from './event-calendar.types.ts';

/** One event as it appears on one day of the grid. */
export type EventCalendarDayEntry = {
  /** Unique within the calendar: the event's id and its position in the input. */
  key: string;
  event: EventCalendarEvent;
  allDay: boolean;
  /** Whether the event covers more than one day. */
  multiDay: boolean;
  /** Whether this day is the event's first day (not clipped by the visible range). */
  isStart: boolean;
  /** Whether this day is the event's last day (not clipped by the visible range). */
  isEnd: boolean;
  /** The formatted start time, on the first day of a timed event only. */
  timeLabel: string | undefined;
  /** When a timed event starts. */
  startInstant: Date | undefined;
  /** When a timed event ends, when it says so with a time. */
  endInstant: Date | undefined;
};

/** The most days one event is expanded across, a safety bound for a runaway `end`. */
const MAXIMUM_EVENT_DAYS = 366;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
/** An ISO date-time with no zone: a time on the wall. */
const WALL_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(:\d{2})?(?:\.\d+)?$/;
/** The zone of an absolute ISO date-time. */
const ZONE_SUFFIX = /(?:Z|[+-]\d{2}(?::?\d{2})?)$/i;

/** `no events`, `1 event` or `3 events`. */
export function describeEventCount(count: number): string {
  if (count === 0) return 'no events';
  return count === 1 ? '1 event' : `${count} events`;
}

type ParsedEvent = {
  startIso: string;
  endIso: string;
  allDay: boolean;
  startInstant: Date | undefined;
  endInstant: Date | undefined;
};

type ParsedMoment = { iso: string; instant: Date | undefined };

function localIso(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/**
 * The instant a date-time names. Without a zone suffix it is a time on the wall in `timeZone`; the
 * platform's own parser reads it in the host's zone, so it is used only when there is no `timeZone`.
 */
function instantOf(value: string, timeZone: string | undefined): Date {
  if (timeZone === undefined || (value.includes('T') && ZONE_SUFFIX.test(value))) {
    return new Date(value);
  }
  const [, date = '', time = '', seconds = ':00'] = WALL_TIME.exec(value) ?? [];
  if (Number.isNaN(Date.parse(`${date}T${time}${seconds}Z`))) return new Date(Number.NaN);
  return new Date(instantAt({ date, time: `${time}${seconds}` }, timeZone));
}

function parseMoment(value: string | undefined, timeZone: string | undefined): ParsedMoment | null {
  if (typeof value !== 'string' || value === '') return null;
  if (DATE_ONLY.test(value)) return parseIsoDate(value) ? { iso: value, instant: undefined } : null;
  const instant = instantOf(value, timeZone);
  if (Number.isNaN(instant.getTime())) return null;
  const iso = timeZone === undefined ? localIso(instant) : wallClockAt(instant, timeZone).date;
  return parseIsoDate(iso) ? { iso, instant } : null;
}

function isMidnight(date: Date, timeZone: string | undefined): boolean {
  if (timeZone !== undefined) {
    return date.getUTCMilliseconds() === 0 && wallClockAt(date, timeZone).time === '00:00:00';
  }
  return (
    date.getHours() === 0 &&
    date.getMinutes() === 0 &&
    date.getSeconds() === 0 &&
    date.getMilliseconds() === 0
  );
}

function parseEvent(event: EventCalendarEvent, timeZone: string | undefined): ParsedEvent | null {
  const start = parseMoment(event.start, timeZone);
  if (!start) return null;
  const allDay = event.allDay === true || DATE_ONLY.test(event.start);
  // An unparsable `end` is ignored rather than hiding the event: it becomes a one-day event.
  const end = parseMoment(event.end, timeZone) ?? start;
  if (!allDay && start.instant && end.instant) {
    if (end.instant.getTime() < start.instant.getTime()) return null;
  } else if (end.iso < start.iso) {
    return null;
  }
  let endIso = end.iso;
  // A timed event ending at exactly 00:00 stops at that instant, so it does not claim that day.
  if (!allDay && end.instant && end.iso > start.iso && isMidnight(end.instant, timeZone)) {
    endIso = toIsoDate(addDays(parseIsoDate(end.iso)!, -1));
  }
  const first = parseIsoDate(start.iso)!;
  const cap = toIsoDate(addDays(first, MAXIMUM_EVENT_DAYS - 1));
  if (endIso > cap) endIso = cap;
  return {
    startIso: start.iso,
    endIso,
    allDay,
    startInstant: allDay ? undefined : start.instant,
    endInstant: allDay || end === start ? undefined : end.instant,
  };
}

/**
 * Place events on the days they cover, clipped to `rangeStartIso`..`rangeEndIso` (inclusive).
 * Each day's entries are ordered all-day first (multi-day before single-day, then by start, then
 * title), then timed by start time then title, and finally by input order. Dates and times are read
 * in `timeZone`, or in the host's zone without one.
 */
export function placeEvents(
  events: readonly EventCalendarEvent[],
  rangeStartIso: string,
  rangeEndIso: string,
  formatTime: (instant: Date) => string,
  timeZone?: string,
): Map<string, EventCalendarDayEntry[]> {
  const days = new Map<string, EventCalendarDayEntry[]>();
  const order = new Map<string, number>();
  const instants = new Map<string, number>();
  const rangeStart = parseIsoDate(rangeStartIso)!;
  events.forEach((event, index) => {
    const parsed = parseEvent(event, timeZone);
    if (!parsed) return;
    if (parsed.endIso < rangeStartIso || parsed.startIso > rangeEndIso) return;
    const key = `${event.id}:${index}`;
    order.set(key, index);
    instants.set(key, parsed.startInstant?.getTime() ?? 0);
    const multiDay = parsed.startIso !== parsed.endIso;
    const firstIso = parsed.startIso > rangeStartIso ? parsed.startIso : rangeStartIso;
    let cursor = parseIsoDate(firstIso) ?? rangeStart;
    for (let iso = toIsoDate(cursor); iso <= parsed.endIso && iso <= rangeEndIso;) {
      const isStart = iso === parsed.startIso;
      const entry: EventCalendarDayEntry = {
        key,
        event,
        allDay: parsed.allDay,
        multiDay,
        isStart,
        isEnd: iso === parsed.endIso,
        timeLabel:
          !parsed.allDay && isStart && parsed.startInstant
            ? formatTime(parsed.startInstant)
            : undefined,
        startInstant: parsed.startInstant,
        endInstant: parsed.endInstant,
      };
      const existing = days.get(iso);
      if (existing) existing.push(entry);
      else days.set(iso, [entry]);
      cursor = addDays(cursor, 1);
      iso = toIsoDate(cursor);
    }
  });
  for (const entries of days.values()) {
    entries.sort((left, right) => {
      if (left.allDay !== right.allDay) return left.allDay ? -1 : 1;
      if (left.allDay) {
        if (left.multiDay !== right.multiDay) return left.multiDay ? -1 : 1;
        const byStart = left.event.start.localeCompare(right.event.start);
        if (byStart !== 0) return byStart;
      } else {
        const byInstant = (instants.get(left.key) ?? 0) - (instants.get(right.key) ?? 0);
        if (byInstant !== 0) return byInstant;
      }
      const byTitle = left.event.title.localeCompare(right.event.title);
      if (byTitle !== 0) return byTitle;
      return (order.get(left.key) ?? 0) - (order.get(right.key) ?? 0);
    });
  }
  return days;
}
