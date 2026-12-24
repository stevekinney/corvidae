import type { HTMLAttributes } from 'svelte/elements';

/** One of a day's windows, for a day that holds more than one. */
export type WeekScheduleWindow = {
  /** When the window starts, as text such as "2:00 pm". */
  start: string;
  /** When the window ends, as text such as "8:00 pm". */
  end: string;
  /** Set when the window ends after midnight. The range then reads "next day" after the end time. */
  endsNextDay?: boolean;
  /** What happens in the window, such as "Happy hour". */
  description?: string;
  /** Marks this window as running now, with the "On now" pill. */
  live?: boolean;
};

/** One row of a week schedule: a day, the window or windows it runs, and what happens in them. */
export type WeekScheduleDay = {
  /** The day as short text, such as "Mon". It fills the fixed day column. */
  day: string;
  /** When the window starts, as text such as "2:00 pm". Left out on a closed day. */
  start?: string;
  /** When the window ends, as text such as "8:00 pm". Left out on a closed day. */
  end?: string;
  /**
   * Marks a day with no window. The row stays in the list and reads "Closed" in muted text, so a
   * missing day is never mistaken for a gap in the data.
   */
  closed?: boolean;
  /** Set when the window ends after midnight, on the following day. The range then reads "next day" after the end time. */
  endsNextDay?: boolean;
  /** What happens in the window, such as "Happy hour". */
  description?: string;
  /** Marks this row as today: it carries a tonal fill and a stronger day name and is announced as the current date. */
  today?: boolean;
  /** Marks the window as running now: an inverted "On now" pill carries the signal instead of colour. */
  live?: boolean;
  /**
   * The day's windows, for a day with several: they stack under one day label and one today fill,
   * in the order given. A non-empty list replaces the day's own `start`, `end`, `endsNextDay`,
   * `description` and `live`; `closed` wins over both.
   */
  windows?: WeekScheduleWindow[];
};

/** Props for the WeekSchedule component. */
export type WeekScheduleProps = Omit<HTMLAttributes<HTMLOListElement>, 'class'> & {
  /** The days in reading order, one row each. */
  days: WeekScheduleDay[];
  /** Accessible name of the list, such as "Weekly schedule". Left unset, the list is unnamed. */
  label?: string;
  /** Text of the live pill. Defaults to "On now". */
  liveLabel?: string;
  /** Text of a closed day's row. Defaults to "Closed". */
  closedLabel?: string;
  /**
   * What stands between a window's start and end, spaced on both sides, such as "to" for
   * "3 to 6 pm".
   * @default "–"
   */
  rangeLabel?: string;
  /** Custom class merged with `.cinder-week-schedule`. */
  class?: string;
};
