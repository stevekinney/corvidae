/**
 * The one place that decides whether Interborough can store a repeat. Weft and the Bureau take a
 * cron expression or an elapsed interval; Cinder's `ScheduleValue` can also hold repeats counted in
 * calendar days, which neither can. Interborough's forms never offer those, so meeting one here is
 * a defect, and it's refused rather than written as something else.
 */
import type { ScheduleIntervalUnit, ScheduleValue } from '@lostgradient/cinder';

const STORABLE_UNITS: readonly ScheduleIntervalUnit[] = ['minutes', 'hours'];

/** The elapsed interval of a value that isn't a cron. Throws a `RangeError` for any other repeat. */
export function storableInterval(value: Exclude<ScheduleValue, { cron: string }>): {
  readonly unit: ScheduleIntervalUnit;
  readonly count: number;
} {
  if ('every' in value && STORABLE_UNITS.includes(value.every.unit)) return value.every;
  throw new RangeError(
    'Interborough stores a schedule as a cron expression or an interval in minutes or hours.',
  );
}
