import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

/** Tone of an event chip. Each tone also has its own dot shape, so it is never colour alone. */
export type EventCalendarTone = 'accent' | 'neutral' | 'success' | 'warning' | 'danger';

/**
 * One event on the calendar.
 *
 * An event is all-day when `allDay` is `true` or `start` is a bare `YYYY-MM-DD` date. Otherwise
 * `start` and `end` are ISO date-times: without a zone suffix they are wall-clock time in the
 * calendar's `timeZone`, with `Z` or an offset they are absolute instants, and either way the event
 * lands on the day they fall on in that zone. A bare date is the same day in every zone.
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
  /**
   * What kind of entry this is, such as `Appointment` or `Due`. The `days` layout reads it as the
   * first words of the entry's name, and draws it on a `marked` entry.
   */
  kind?: string;
  /**
   * A date to know about, such as a deadline, rather than something that fills the day. The `days`
   * layout gives it a dashed outline and puts it after the day's other entries.
   */
  marked?: boolean;
};

/** What a caller's own `toolbar` for the `days` layout is given. */
export type EventCalendarToolbar = {
  /** The visible days, such as `Nov 9 – 15, 2026`. */
  label: string;
  /** Shows the days before these. */
  previous: () => void;
  /** Shows the days after these. */
  next: () => void;
  /** Shows the days with today in them. */
  today: () => void;
};

/** Props for the EventCalendar component: events in the day cells of a month, or in a run of days. */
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
   * The current day (`YYYY-MM-DD`). Defaults to the date in `timeZone`, refreshed when the page
   * becomes visible and every minute. Tests pass it.
   */
  today?: string | undefined;
  /**
   * The IANA time zone events are placed and timed in, such as `America/Los_Angeles`. Defaults to
   * the host's zone, which an unknown name also falls back to.
   */
  timeZone?: string | undefined;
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
  /** Level of the calendar's heading, `2` to `4`; the day headings below it are one level deeper. In the `days` layout without the built-in toolbar, the day headings take this level. @default 2 */
  headingLevel?: 2 | 3 | 4;
  /**
   * Which layout to render. `auto` renders both and lets a container query at `40rem` choose, so
   * the server HTML is right at every width. `grid` and `agenda` render only that layout at every
   * width. `days` shows `dayCount` days from `startDate` side by side, and as a list in a container
   * of `35rem` or less. @default "auto"
   */
  layout?: 'auto' | 'grid' | 'agenda' | 'days';
  /**
   * First day of the `days` layout, `YYYY-MM-DD`. Bindable. Defaults to today, or to the first day
   * of today's week when `dayCount` is a whole number of weeks.
   */
  startDate?: string | undefined;
  /** How many days the `days` layout shows, `1` to `14`. @default 7 */
  dayCount?: number;
  /** Called with `YYYY-MM-DD` when the `days` layout moves to another first day. */
  onStartDateChange?: (startDate: string) => void;
  /**
   * Whether days with no entries stay when the `days` layout is a list. Side by side, every day
   * keeps its column. @default true
   */
  emptyDaysVisible?: boolean;
  /** Whether the `days` layout has a toolbar. @default true */
  toolbarVisible?: boolean;
  /** Replaces the toolbar of the `days` layout. */
  toolbar?: Snippet<[EventCalendarToolbar]>;
  /**
   * Heading of one day in the `days` layout, which also names its region. Defaults to a short date,
   * with ", today" after today's.
   */
  dayLabel?: (day: { date: string; today: boolean }) => string;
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
  /** Accessible name of the previous button in the `days` layout. @default "Previous days" */
  previousDaysLabel?: string;
  /** Accessible name of the next button in the `days` layout. @default "Next days" */
  nextDaysLabel?: string;
  /**
   * Time of a timed entry in the `days` layout. `start` and `end` are instants, and `end` is left
   * out when the event has none, so format them in the calendar's `timeZone`. Defaults to the
   * locale's own times, such as `2:00 – 3:00 PM`.
   */
  timeLabel?: (event: EventCalendarEvent, time: { start: Date; end?: Date }) => string;
  /** Label of an all-day entry in the `days` layout. @default "All day" */
  allDayLabel?: string;
  /** Text of the overflow button for `count` hidden events. Defaults to `+N more`. */
  moreLabel?: (count: number) => string;
  /**
   * Message when there is nothing to list: a month with no events in the agenda, or the `days`
   * layout as a list with its empty days left out. Defaults to `No events this month` or
   * `No events on these days`.
   */
  emptyLabel?: string;
  /** Additional classes for the root node. */
  class?: string;
};
