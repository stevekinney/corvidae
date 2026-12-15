import type { HTMLAttributes } from 'svelte/elements';

/** Tone of an event chip. Each tone also has its own dot shape, so it is never colour alone. */
export type EventCalendarTone = 'accent' | 'neutral' | 'success' | 'warning' | 'danger';

/**
 * One event on the calendar.
 *
 * An event is all-day when `allDay` is `true` or `start` is a bare `YYYY-MM-DD` date. Otherwise
 * `start` and `end` are ISO date-times: without a zone suffix they are local time, with `Z` or an
 * offset they are absolute instants, and either way the event lands on the local day they fall on.
 * An all-day `end` is inclusive. A timed `end` at exactly `00:00` is exclusive, so it does not
 * claim its final day. An event with an unparsable `start`, or an `end` before its `start`, is
 * skipped.
 */
export type EventCalendarEvent = {
  /** Stable identifier, unique within the calendar. */
  id: string;
  /** Visible name of the event. */
  title: string;
  /** `YYYY-MM-DD` for an all-day event, or an ISO date-time. */
  start: string;
  /** Last day (all-day, inclusive) or end time. Defaults to `start`. */
  end?: string;
  /** Force an all-day event even when `start` carries a time. */
  allDay?: boolean;
  /** Chip tone. Defaults to `neutral`. */
  tone?: EventCalendarTone;
  /** Renders the chip as a link to this address instead of a button. */
  href?: string;
};

/** Props for the EventCalendar component: a month view with events in its day cells. */
export type EventCalendarProps = Omit<
  HTMLAttributes<HTMLDivElement>,
  'class' | 'children' | 'onchange'
> & {
  /**
   * Visible month as `YYYY-MM`. Bindable. Defaults to the month of `today`; an invalid string
   * falls back to the month of `today`.
   */
  month?: string | undefined;
  /**
   * The current local day (`YYYY-MM-DD`). Defaults to the host's local date, refreshed when the
   * page becomes visible and every minute. Tests pass it.
   */
  today?: string | undefined;
  /** Events to place on the calendar. */
  events: EventCalendarEvent[];
  /** First weekday index, `0` Sunday to `6` Saturday. Defaults to `0`. @default 0 */
  firstDayOfWeek?: number;
  /** Locale for month, weekday and time formatting. Defaults to `en-US`. @default "en-US" */
  locale?: string;
  /**
   * Events a day cell shows before the rest collapse behind a `+N more` button that opens a
   * popover listing every event of that day. An integer of at least `1`. @default 3
   */
  maxEventsPerDay?: number;
  /** Accessible name of the whole calendar. Defaults to `Event calendar`. @default "Event calendar" */
  label?: string;
  /** Level of the month heading, `2` to `4`; the day headings below it are one level deeper. @default 2 */
  headingLevel?: 2 | 3 | 4;
  /**
   * Which layout to render. `auto` renders both and lets a container query at `40rem` choose, so
   * the server HTML is right at every width. `grid` and `agenda` render only that layout at every
   * width. @default "auto"
   */
  layout?: 'auto' | 'grid' | 'agenda';
  /** Optional root id. */
  id?: string;
  /** Called with the original event object when its chip is activated. */
  onEventSelect?: (event: EventCalendarEvent) => void;
  /** Called with `YYYY-MM-DD` when a day is clicked, or Enter or Space is pressed on it. */
  onDaySelect?: (date: string) => void;
  /** Called with `YYYY-MM` when the visible month changes. */
  onMonthChange?: (month: string) => void;
  /** Text of the today button. @default "Today" */
  todayLabel?: string;
  /** Accessible name of the previous month button. @default "Previous month" */
  previousMonthLabel?: string;
  /** Accessible name of the next month button. @default "Next month" */
  nextMonthLabel?: string;
  /** Text of the overflow button for `count` hidden events. Defaults to `+N more`. */
  moreLabel?: (count: number) => string;
  /** Message of the agenda layout when the month has no events. @default "No events this month" */
  emptyLabel?: string;
  /** Additional classes for the root node. */
  class?: string;
};
