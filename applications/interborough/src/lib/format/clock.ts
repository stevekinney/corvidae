/**
 * The wall-clock words a page says about "now" and about when something happened, in the viewer's
 * time zone with the zone named once. Boards read them as "Monday, Nov 2", "Times show in Central
 * time (CST)", "10:42 AM" for a time today and "Yesterday, 4:12 PM" for the day before, so the
 * pages that show them (Home, and the chat list) say them one way.
 *
 * Every function takes the instant and the zone, so a page passes the clock it already reads and a
 * test pins both; the zone defaults to the browser's.
 *
 * @module clock
 */

import { formatCompactAge, formatRelativeTime, keepMeridiemAttached } from '@lostgradient/cinder';

/** The locale the product's words are written in; a clock reads the same whatever the browser's. */
const LOCALE = 'en-US';

/** The browser's time zone, or `UTC` where it cannot say. */
export function viewerTimeZone(): string {
  try {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return 'UTC';
  }
}

/** One part of a date as a zone writes it, such as the zone's own name. */
function partOf(
  at: number,
  zone: string,
  options: Intl.DateTimeFormatOptions,
  type: Intl.DateTimeFormatPartTypes,
): string {
  return (
    new Intl.DateTimeFormat(LOCALE, { ...options, timeZone: zone })
      .formatToParts(at)
      .find((part) => part.type === type)?.value ?? ''
  );
}

/** The day as a person reads it at the top of a page: "Monday, Nov 2". */
export function dateLine(at: number, zone: string = viewerTimeZone()): string {
  return new Intl.DateTimeFormat(LOCALE, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    timeZone: zone,
  }).format(at);
}

/**
 * The zone's name as a sentence says it, with its short form: "Central time (CST)". A zone with no
 * generic name of its own (UTC reads "GMT+00:00") is said by its short form alone.
 */
export function zoneName(at: number, zone: string = viewerTimeZone()): string {
  const long = partOf(at, zone, { timeZoneName: 'longGeneric' }, 'timeZoneName');
  const short = partOf(at, zone, { timeZoneName: 'short' }, 'timeZoneName');
  if (long === '' || long.startsWith('GMT')) return short === '' ? zone : short;
  const sentence = long.replace(/ Time$/, ' time');
  return short === '' || short.startsWith('GMT') ? sentence : `${sentence} (${short})`;
}

/**
 * The zone's generic name alone, as a day band names the zone its times are in: "Central time". A
 * zone with no generic name of its own is said by its short form.
 */
export function zoneLabel(at: number, zone: string = viewerTimeZone()): string {
  const long = partOf(at, zone, { timeZoneName: 'longGeneric' }, 'timeZoneName');
  if (long === '' || long.startsWith('GMT')) return zoneName(at, zone);
  return long.replace(/ Time$/, ' time');
}

/** The sentence that says which zone every time on a page is in: "Times show in Central time (CST)". */
export function timesShowIn(at: number, zone: string = viewerTimeZone()): string {
  return `Times show in ${zoneName(at, zone)}`;
}

/** The clock of an instant in a zone, on a twelve-hour clock: "10:42 AM". */
export function clockTime(at: number, zone: string = viewerTimeZone()): string {
  return keepMeridiemAttached(
    new Intl.DateTimeFormat(LOCALE, {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: zone,
    }).format(at),
  );
}

/**
 * The clock of an instant in a zone to the millisecond, on a twelve-hour clock: "10:42:11.007 AM".
 * For lines of one log, which are often milliseconds apart.
 */
export function clockTimeWithMilliseconds(at: number, zone: string = viewerTimeZone()): string {
  return keepMeridiemAttached(
    new Intl.DateTimeFormat(LOCALE, {
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
      fractionalSecondDigits: 3,
      timeZone: zone,
    }).format(at),
  );
}

/** The clock of an instant in a zone to the second, on a twelve-hour clock: "10:42:11 AM". */
export function clockTimeWithSeconds(at: number, zone: string = viewerTimeZone()): string {
  return keepMeridiemAttached(
    new Intl.DateTimeFormat(LOCALE, {
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
      timeZone: zone,
    }).format(at),
  );
}

/**
 * The day and the clock of an instant in a zone, whatever day it is: "Mon, Nov 2, 10:30 AM". A run's
 * page says when the run started this way, because the run is read long after it happened and a
 * word like "today" would stop being true.
 */
export function dayStamp(at: number, zone: string = viewerTimeZone()): string {
  const day = new Intl.DateTimeFormat(LOCALE, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: zone,
  }).format(at);
  return `${day}, ${clockTime(at, zone)}`;
}

/**
 * The day of an instant and nothing else, for a line that says when something was put away: "Nov 3"
 * this year, and "Nov 3, 2025" for another year, by the zone's calendar.
 */
export function shortDate(at: number, now: number, zone: string = viewerTimeZone()): string {
  const sameYear =
    partOf(at, zone, { year: 'numeric' }, 'year') ===
    partOf(now, zone, { year: 'numeric' }, 'year');
  return new Intl.DateTimeFormat(LOCALE, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
    timeZone: zone,
  }).format(at);
}

/** An instant written in UTC, for the tooltip of a time shown in the viewer's zone: "Nov 11, 2026, 7:42 PM UTC". */
export function utcStamp(at: number): string {
  return `${keepMeridiemAttached(
    new Intl.DateTimeFormat(LOCALE, {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'UTC',
    }).format(at),
  )} UTC`;
}

/**
 * How long something has waited, for the end of a line that says when it began: "just now" under a
 * minute, "4 min ago" to the nearest minute under an hour, "1 h ago" in whole hours through the
 * day, then the day and clock it began ("Sun Nov 1, 4:12 PM"). The minute rounds as the
 * notification bell's does, so a review asked 3 minutes 40 seconds ago reads "4 min ago" in both.
 */
export function waitedFor(at: number, now: number, zone: string = viewerTimeZone()): string {
  const elapsed = now - at;
  if (elapsed < 60_000) return 'just now';
  if (elapsed < 86_400_000) return `${formatCompactAge(at, { now, timeZone: zone })} ago`;
  return formatRelativeTime(at, { now, timeZone: zone });
}

/**
 * How long something has been waiting, as a duration for "waiting 4 min" (rows 25f, 26o): under a
 * minute "1 min", then minutes, hours ("1 h") and days ("1 day", "3 days").
 */
export function waitingFor(at: number, now: number): string {
  const elapsed = Math.max(0, now - at);
  // Whole minutes, never rounded up, so 59.5 minutes is "59 min" as the list's "59 min ago" says,
  // and the hour is "1 h", never "60 min" (row 25f).
  if (elapsed < 3_600_000) return `${String(Math.max(1, Math.floor(elapsed / 60_000)))} min`;
  if (elapsed < 86_400_000) return `${String(Math.floor(elapsed / 3_600_000))} h`;
  const days = Math.floor(elapsed / 86_400_000);
  return days === 1 ? '1 day' : `${String(days)} days`;
}

/**
 * How long is left until `at` when it is less than an hour: "10 min" in whole minutes, never
 * rounded up, and "12 s" in the last one, as Cinder's approval card counts beside it. `undefined`
 * with an hour or more to go, and once it has passed.
 */
export function lastHourLeft(at: number, now: number): string | undefined {
  const seconds = Math.ceil((at - now) / 1_000);
  if (seconds <= 0 || seconds >= 3_600) return undefined;
  return seconds < 60 ? `${String(seconds)} s` : `${String(Math.floor(seconds / 60))} min`;
}

/**
 * The calendar day of an instant in a zone, as a number that two instants on one day share and that
 * grows by one each day, so the difference of two is the days between them.
 */
export function calendarDay(at: number, zone: string = viewerTimeZone()): number {
  return dayNumber(at, zone);
}

/** The calendar day of an instant in a zone, as a number that two instants on one day share. */
function dayNumber(at: number, zone: string): number {
  const year = Number(partOf(at, zone, { year: 'numeric' }, 'year'));
  const month = Number(partOf(at, zone, { month: 'numeric' }, 'month'));
  const day = Number(partOf(at, zone, { day: 'numeric' }, 'day'));
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

/**
 * When something happened, for a row that says when it last changed: the clock alone for today
 * ("10:42 AM"), "Yesterday, 4:12 PM" for the day before, and the day and clock for anything older
 * ("Thu, Oct 29, 4:12 PM"). A time in the future is today's.
 */
export function rowTime(at: number, now: number, zone: string = viewerTimeZone()): string {
  const days = dayNumber(now, zone) - dayNumber(at, zone);
  if (days <= 0) return clockTime(at, zone);
  if (days === 1) return `Yesterday, ${clockTime(at, zone)}`;
  const day = new Intl.DateTimeFormat(LOCALE, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: zone,
  }).format(at);
  return `${day}, ${clockTime(at, zone)}`;
}

/**
 * When something began, for a line that names the day as well as the clock: "Today, 10:30 AM",
 * "Yesterday, 4:12 PM", and "Thu, Oct 29, 11:05 AM" for anything older. It is {@link rowTime} with
 * the day said for today too, since a line of details has no row around it to say "today".
 */
export function dayAndTime(at: number, now: number, zone: string = viewerTimeZone()): string {
  return dayNumber(now, zone) - dayNumber(at, zone) <= 0
    ? `Today, ${clockTime(at, zone)}`
    : rowTime(at, now, zone);
}

/**
 * When something happened, for the middle of a sentence: "today at 10:30 AM", "yesterday at 4:12 PM"
 * and "Thu, Oct 29 at 11:05 AM". It is {@link dayAndTime} said as a phrase, so a line that reads
 * "Written by a model {phrase}" never carries a capital or a comma between the day and the clock.
 */
export function sentenceTime(at: number, now: number, zone: string = viewerTimeZone()): string {
  const text = dayAndTime(at, now, zone);
  const split = text.lastIndexOf(', ');
  if (split === -1) return text;
  const day = text.slice(0, split);
  return `${/^(Today|Yesterday)$/.test(day) ? day.toLowerCase() : day} at ${text.slice(split + 2)}`;
}
