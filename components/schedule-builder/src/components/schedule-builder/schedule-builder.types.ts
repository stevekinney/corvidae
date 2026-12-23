import type { HTMLAttributes } from 'svelte/elements';

/**
 * The unit of an "Every N minutes or hours" schedule.
 */
export type ScheduleIntervalUnit = 'minutes' | 'hours';

/**
 * The unit of a repeat counted in calendar days. A day here is a date in the schedule's zone, not
 * 24 hours, so it is not a {@link ScheduleIntervalUnit}: a day is 23 or 25 hours long when clocks
 * change.
 */
export type ScheduleCalendarUnit = 'days' | 'weeks';

/**
 * The choices the Repeats field offers. `interval` emits an `every` value, because a cron step such
 * as `*\/7` restarts at the top of each hour or day and so cannot repeat an uneven interval exactly.
 * `calendar-interval` and `after-completion` emit a value of the same name, and are offered only
 * when `repeatsOptions` lists them. Every other choice lowers to a cron expression.
 */
export type ScheduleRepeats =
  | 'daily'
  | 'weekdays'
  | 'weekends'
  | 'custom-days'
  | 'monthly'
  | 'interval'
  | 'cron'
  | 'calendar-interval'
  | 'after-completion';

/**
 * The emitted recurrence value. A cron value is read in `timeZone`. An interval value counts
 * `count` units from the moment the schedule starts, matching the duration form Weft's and the
 * Bureau's `schedules.create` take; it carries the zone the person chose so that switching back to
 * a time of day keeps it, but the zone does not change when an interval fires. A calendar interval
 * and an after-completion repeat count dates in `timeZone` and have no time of day. Both are
 * emitted only when `repeatsOptions` offers them, and a consumer that cannot store one refuses it.
 */
export type ScheduleValue =
  | {
      /** The 5-field cron expression, space-separated (minute hour day-of-month month day-of-week). */
      cron: string;
      /** The IANA time zone the expression's wall-clock times are read in, such as `America/Los_Angeles`. */
      timeZone: string;
    }
  | {
      /** How often the schedule fires, counted from its start. */
      every: {
        /** The interval unit. */
        unit: ScheduleIntervalUnit;
        /** How many units between fires. A positive integer. */
        count: number;
      };
      /** The IANA time zone the person chose. An interval ignores it when it fires. */
      timeZone: string;
    }
  | {
      /** A repeat on fixed dates, counted from a start date. */
      calendarInterval: {
        /** The calendar unit. */
        unit: ScheduleCalendarUnit;
        /** How many units between dates. A positive integer. */
        count: number;
        /** The first date, `YYYY-MM-DD`. */
        startDate: string;
      };
      /** The IANA time zone the dates are read in. */
      timeZone: string;
    }
  | {
      /** A repeat that comes back a while after the last one is completed. */
      afterCompletion: {
        /** The calendar unit. */
        unit: ScheduleCalendarUnit;
        /** How many units after the date of completion. A positive integer. */
        count: number;
      };
      /** The IANA time zone that decides the date of completion. */
      timeZone: string;
    };

/**
 * A single computed upcoming fire, as returned by the injected
 * {@link ScheduleBuilderProps.computeNextFires} callback. The component never
 * computes or formats times itself (it ships no date/cron dependency): the
 * consumer returns already-formatted display strings.
 */
export type ScheduleFire = {
  /** Stable identity for the keyed preview list. */
  id: string;
  /** Human-readable label for this fire, e.g. "Mon Jun 1, 09:00". */
  label: string;
};

/**
 * How the builder is laid out. `default` is the full block: Repeats and At, then Time zone, then
 * a Runs panel that reads the schedule back as a sentence and lists the next runs, then the
 * policy selects. `compact` fits a form that already says what runs: Repeats, At and Time zone in
 * one row, the policy selects, then a plain Next runs list with no sentence and no panel.
 */
export type ScheduleBuilderVariant = 'default' | 'compact';

/** One choice of a policy select, such as the overlap policy. */
export type SchedulePolicyOption = {
  /** The value `onOverlapChange` reports when this choice is picked. */
  value: string;
  /** The words the select shows for this choice. */
  label: string;
};

/**
 * Props for the ScheduleBuilder component.
 *
 * ScheduleBuilder is a presentational recurrence-definition control. It owns
 * no scheduling execution, persistence, or date math. It is date-library-free:
 * the "next N fires" preview is produced by the injected `computeNextFires`
 * callback, and degrades gracefully (the preview is hidden) when the callback
 * is absent. Scope is recurrence, plus two optional policy selects the consumer owns the values of:
 * what to do when a run is still going (`overlap`) and whether to catch up on occurrences missed
 * while the app was off (`catchUp`). Jitter and backfill windows belong to the consumer's form.
 */
export type ScheduleBuilderProps = Omit<
  HTMLAttributes<HTMLDivElement>,
  'class' | 'children' | 'onchange'
> & {
  /**
   * The current recurrence value (controlled). Pass the value returned from
   * `onValueChange` back in to commit an edit. When omitted, the component starts
   * from every day at 9:00 AM (`0 9 * * *`) in the browser's time zone.
   */
  value?: ScheduleValue | undefined;
  /**
   * Called whenever the user edits the recurrence. Receives the next
   * {@link ScheduleValue}; an invalid custom cron is not emitted. The consumer owns
   * persistence.
   */
  onValueChange?: ((value: ScheduleValue) => void) | undefined;
  /**
   * Injected next-fires computation. The component passes the current value and
   * the requested count and renders whatever fires the consumer returns. When
   * omitted, the preview list is hidden (the component ships no date logic).
   */
  computeNextFires?: ((value: ScheduleValue, count: number) => ScheduleFire[]) | undefined;
  /**
   * How many upcoming fires to request from `computeNextFires`. Defaults to 5.
   */
  previewCount?: number | undefined;
  /**
   * The time zones the Time zone field offers. Defaults to every zone the runtime
   * knows (`Intl.supportedValuesOf('timeZone')`). The value's zone is always offered.
   */
  timeZones?: readonly string[] | undefined;
  /**
   * Whether the Time zone field is drawn, for the choices that are read in a zone. Set it to
   * `false` when the page chooses the zone somewhere else; the value still carries it.
   * @default true
   */
  timeZoneVisible?: boolean | undefined;
  /**
   * The choices the Repeats field offers, in order. Defaults to every choice but
   * `calendar-interval` and `after-completion`. With one choice there is nothing to pick, so the
   * Repeats field is not drawn: `['after-completion']` shows that repeat alone. The value's own
   * choice is always offered.
   */
  repeatsOptions?: readonly ScheduleRepeats[] | undefined;
  /**
   * The units an after-completion repeat can count in. With one, the unit is words after the count
   * instead of a field. The value's own unit is always offered. Defaults to days and weeks.
   */
  afterCompletionUnits?: readonly ScheduleCalendarUnit[] | undefined;
  /**
   * The words around the count of an after-completion repeat, such as `before`
   * "Next one appears" and `after` "after I complete this one". Nothing comes before it by
   * default, and "after completion" comes after it.
   */
  afterCompletionText?: { before?: string | undefined; after?: string | undefined } | undefined;
  /** Accessible label for the whole control. Defaults to "Schedule". */
  label?: string | undefined;
  /**
   * How the block is laid out; see {@link ScheduleBuilderVariant}.
   * @default "default"
   */
  variant?: ScheduleBuilderVariant | undefined;
  /**
   * The chosen overlap policy: what happens when a run is still going as the next one is due. The
   * select is drawn only when this is set. The builder does not own it, so pass the value back
   * from `onOverlapChange`.
   */
  overlap?: string | undefined;
  /** Called with the picked choice's `value` when the overlap select changes. */
  onOverlapChange?: ((value: string) => void) | undefined;
  /**
   * The choices of the overlap select. Defaults to `skip` ("Skip this one") and `allow` ("Start
   * another run").
   */
  overlapOptions?: readonly SchedulePolicyOption[] | undefined;
  /**
   * Label of the overlap select.
   * @default "If a run is still going"
   */
  overlapLabel?: string | undefined;
  /**
   * Whether to catch up on occurrences missed while the app was off. The select is drawn only
   * when this is set. The builder does not own it, so pass the value back from `onCatchUpChange`.
   */
  catchUp?: boolean | undefined;
  /** Called with `true` or `false` when the catch-up select changes. */
  onCatchUpChange?: ((value: boolean) => void) | undefined;
  /**
   * Label of the catch-up select. Name the product here ("If Interborough was off").
   * @default "If the app was off"
   */
  catchUpLabel?: string | undefined;
  /**
   * The words of the catch-up select's two choices.
   * @default { on: "Catch up on missed runs", off: "Don’t catch up on missed runs" }
   */
  catchUpOptionLabels?: { on: string; off: string } | undefined;
  /** Additional CSS classes applied to the root element. */
  class?: string | undefined;
};

/**
 * Schema-facing mirror of {@link ScheduleValue}.
 * @schemaObject
 */
export type ScheduleValueSchema =
  | { cron: string; timeZone: string }
  | { every: { unit: ScheduleIntervalUnit; count: number }; timeZone: string }
  | {
      calendarInterval: { unit: ScheduleCalendarUnit; count: number; startDate: string };
      timeZone: string;
    }
  | { afterCompletion: { unit: ScheduleCalendarUnit; count: number }; timeZone: string };

/**
 * Cinder-specific schema surface for ScheduleBuilder.
 *
 * The `onValueChange` and `computeNextFires` props are documented but
 * unsupported by JSON Schema because functions cannot be modeled.
 */
export type ScheduleBuilderSchemaProps = {
  /**
   * The current recurrence value (controlled). When omitted, the component
   * starts from every day at 9:00 AM (`0 9 * * *`) in the browser's time zone.
   * @schemaObject
   */
  value?: ScheduleValueSchema | undefined;
  /**
   * How many upcoming fires to request from `computeNextFires`. Defaults to 5.
   */
  previewCount?: number | undefined;
  /**
   * The time zones the Time zone field offers. Defaults to every zone the runtime knows.
   */
  timeZones?: readonly string[] | undefined;
  /**
   * Whether the Time zone field is drawn, for the choices that are read in a zone.
   * @default true
   */
  timeZoneVisible?: boolean | undefined;
  /**
   * The choices the Repeats field offers, in order. Defaults to every choice but
   * `calendar-interval` and `after-completion`. With one choice the Repeats field is not drawn.
   */
  repeatsOptions?: readonly ScheduleRepeats[] | undefined;
  /**
   * The units an after-completion repeat can count in. With one, the unit is words after the count
   * instead of a field. The value's own unit is always offered. Defaults to days and weeks.
   */
  afterCompletionUnits?: readonly ScheduleCalendarUnit[] | undefined;
  /**
   * The words around the count of an after-completion repeat, such as `before`
   * "Next one appears" and `after` "after I complete this one". Nothing comes before it by
   * default, and "after completion" comes after it.
   */
  afterCompletionText?: { before?: string | undefined; after?: string | undefined } | undefined;
  /** Accessible label for the whole control. Defaults to "Schedule". */
  label?: string | undefined;
  /**
   * How the block is laid out: the full block with a Runs panel (`default`), or one row of fields
   * and a plain Next runs list (`compact`).
   * @default "default"
   */
  variant?: ScheduleBuilderVariant | undefined;
  /** The chosen overlap policy. The overlap select is drawn only when this is set. */
  overlap?: string | undefined;
  /** The choices of the overlap select. Defaults to skip and allow. */
  overlapOptions?: readonly SchedulePolicyOption[] | undefined;
  /**
   * Label of the overlap select.
   * @default "If a run is still going"
   */
  overlapLabel?: string | undefined;
  /** Whether to catch up on occurrences missed while the app was off. The select is drawn only when this is set. */
  catchUp?: boolean | undefined;
  /**
   * Label of the catch-up select.
   * @default "If the app was off"
   */
  catchUpLabel?: string | undefined;
  /** The words of the catch-up select's two choices. */
  catchUpOptionLabels?: { on: string; off: string } | undefined;
  /** Additional CSS classes applied to the root element. */
  class?: string | undefined;
};
