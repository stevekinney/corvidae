/**
 * Reading an instant as the date and time on the wall in a time zone, and back. With no zone
 * these read the host's own, so a component with an optional `timeZone` prop has one path, not two.
 */

/** What a clock and a calendar on the wall show. */
export type WallClock = {
  /** The day, `YYYY-MM-DD`. */
  date: string;
  /** The time of day on a 24-hour clock, `HH:MM:SS`. */
  time: string;
};

const formatters = new Map<string | undefined, Intl.DateTimeFormat>();

function formatterFor(timeZone: string | undefined): Intl.DateTimeFormat {
  // The host's zone can change while a page is open, so its formatter is not kept.
  const cached = timeZone === undefined ? undefined : formatters.get(timeZone);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  if (timeZone !== undefined) formatters.set(timeZone, formatter);
  return formatter;
}

/** Whether the runtime knows `timeZone`. An unknown name makes every `Intl` formatter throw. */
export function isKnownTimeZone(timeZone: string): boolean {
  try {
    formatterFor(timeZone);
    return true;
  } catch {
    return false;
  }
}

/** The day and time `instant` falls on in `timeZone`, or in the host's zone without one. */
export function wallClockAt(instant: Date, timeZone?: string): WallClock {
  const parts = new Map(
    formatterFor(timeZone)
      .formatToParts(instant)
      .map((part) => [part.type, part.value]),
  );
  const read = (type: Intl.DateTimeFormatPartTypes) => parts.get(type) ?? '';
  return {
    date: `${read('year').padStart(4, '0')}-${read('month')}-${read('day')}`,
    time: `${read('hour')}:${read('minute')}:${read('second')}`,
  };
}

/** Today's date in `timeZone`, `YYYY-MM-DD`. */
export function todayIsoIn(timeZone?: string, now: Date = new Date()): string {
  return wallClockAt(now, timeZone).date;
}

const wallTime = (clock: WallClock): number => Date.parse(`${clock.date}T${clock.time}Z`);

/**
 * The instant, in epoch milliseconds, at which a wall clock in `timeZone` shows `clock`. A time
 * that happens twice, as clocks go back, is the first of the two. A time that never happens, as
 * clocks go forward, is read with the offset from before the change, so 2:30 AM is 3:30 AM.
 */
export function instantAt(clock: WallClock, timeZone?: string): number {
  const wall = wallTime(clock);
  const offsetAt = (instant: number) => {
    const whole = Math.floor(instant / 1000) * 1000;
    return wallTime(wallClockAt(new Date(whole), timeZone)) - whole;
  };
  // No zone is a day or more from UTC, so these two offsets are the ones before and after any
  // change near this time.
  const before = offsetAt(wall - 86_400_000);
  const after = offsetAt(wall + 86_400_000);
  if (offsetAt(wall - before) === before || before === after) return wall - before;
  return offsetAt(wall - after) === after ? wall - after : wall - before;
}
