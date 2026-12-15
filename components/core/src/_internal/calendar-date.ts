/**
 * Pure date helpers shared by the calendar grids (`Calendar`, `EventCalendar`).
 *
 * Every `Date` these helpers build or read is a UTC-midnight calendar day: only the year, month
 * and day matter, so a grid never shifts across a daylight-saving boundary or the host's time
 * zone. The one exception is {@link localTodayIso}, which reads the host's local date on purpose.
 */

const MINIMUM_CALENDAR_YEAR = 0;
const MAXIMUM_CALENDAR_YEAR = 9999;

/** A UTC-midnight date for `year`, zero-based `monthValue` and `day`, valid for years 0 to 99. */
export function createCalendarDate(year: number, monthValue: number, day: number): Date {
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, monthValue, day);
  return date;
}

/** Parse a strict `YYYY-MM-DD` string; `null` for a malformed or nonexistent day. */
export function parseIsoDate(iso: string | undefined): Date | null {
  if (!iso) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return null;
  const year = Number(match[1]);
  const monthValue = Number(match[2]);
  const day = Number(match[3]);
  if (monthValue < 1 || monthValue > 12) return null;
  const date = createCalendarDate(year, monthValue - 1, day);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== monthValue - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

/** Format a calendar date as `YYYY-MM-DD`. */
export function toIsoDate(date: Date): string {
  const year = String(date.getUTCFullYear()).padStart(4, '0');
  const monthValue = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${monthValue}-${day}`;
}

/** Whether the date's year is one a four-digit `YYYY` string can represent. */
export function isSupportedCalendarDate(date: Date): boolean {
  const year = date.getUTCFullYear();
  return year >= MINIMUM_CALENDAR_YEAR && year <= MAXIMUM_CALENDAR_YEAR;
}

/** The host's local date as `YYYY-MM-DD`. */
export function localTodayIso(): string {
  const today = new Date();
  return `${String(today.getFullYear()).padStart(4, '0')}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
}

/** The first day of the date's month. */
export function startOfMonth(date: Date): Date {
  return createCalendarDate(date.getUTCFullYear(), date.getUTCMonth(), 1);
}

/** The date `days` days after (or before, when negative) `date`. */
export function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

/** The first day of the month `months` months after (or before) the date's month. */
export function addMonths(date: Date, months: number): Date {
  return createCalendarDate(date.getUTCFullYear(), date.getUTCMonth() + months, 1);
}

/** The first day of the week containing `date`, where `weekStart` is `0` (Sunday) to `6`. */
export function startOfWeek(date: Date, weekStart: number): Date {
  const offset = (date.getUTCDay() - weekStart + 7) % 7;
  return addDays(date, -offset);
}

/** The day `day` of the given month, clamped to the month's last day. */
export function clampDayToMonth(year: number, monthValue: number, day: number): Date {
  const lastDay = createCalendarDate(year, monthValue + 1, 0).getUTCDate();
  return createCalendarDate(year, monthValue, Math.min(day, lastDay));
}
