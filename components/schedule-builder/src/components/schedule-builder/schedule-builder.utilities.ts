import { parseIsoDate } from '@lostgradient/foundation/_internal/calendar-date.ts';
import { isKnownTimeZone, todayIsoIn } from '@lostgradient/foundation/_internal/zoned-time.ts';

import type {
  ScheduleCalendarUnit,
  ScheduleIntervalUnit,
  ScheduleRepeats,
  ScheduleValue,
} from './schedule-builder.types.ts';

/** The interval units the "Every N" choice offers, in order. */
export const INTERVAL_UNITS: readonly ScheduleIntervalUnit[] = ['minutes', 'hours'];

/** The units the calendar interval and after-completion choices offer, in order. */
export const CALENDAR_UNITS: readonly ScheduleCalendarUnit[] = ['days', 'weeks'];

/** A count and its unit, in the singular for one: `1 day`, `90 days`. */
function countedUnit(count: number, unit: ScheduleIntervalUnit | ScheduleCalendarUnit): string {
  return `${count} ${count === 1 ? unit.slice(0, -1) : unit}`;
}

/** Weekday chips for the Custom days choice. `value` matches cron day-of-week (0 = Sunday). */
export const WEEKDAYS: readonly { value: number; short: string; long: string }[] = [
  { value: 1, short: 'Mon', long: 'Monday' },
  { value: 2, short: 'Tue', long: 'Tuesday' },
  { value: 3, short: 'Wed', long: 'Wednesday' },
  { value: 4, short: 'Thu', long: 'Thursday' },
  { value: 5, short: 'Fri', long: 'Friday' },
  { value: 6, short: 'Sat', long: 'Saturday' },
  { value: 0, short: 'Sun', long: 'Sunday' },
];

/** The five cron fields, in order, with their valid numeric ranges and hints. */
export const CRON_FIELDS: readonly {
  name: string;
  min: number;
  max: number;
  hint: string;
}[] = [
  { name: 'Minute', min: 0, max: 59, hint: '0–59' },
  { name: 'Hour', min: 0, max: 23, hint: '0–23' },
  { name: 'Day of month', min: 1, max: 31, hint: '1–31' },
  { name: 'Month', min: 1, max: 12, hint: '1–12' },
  { name: 'Day of week', min: 0, max: 6, hint: '0–6 (Sun–Sat)' },
];

/**
 * Validate a single cron field value against its field range. Accepts a
 * wildcard, a step, a range, a comma list, or a plain number. Returns an error
 * message when invalid, or `undefined` when the field is acceptable.
 */
export function validateCronField(rawValue: string, fieldIndex: number): string | undefined {
  const field = CRON_FIELDS[fieldIndex];
  if (!field) return 'Unknown field.';
  const value = rawValue.trim();
  if (value === '') return 'Required.';

  const inRange = (n: number): boolean => Number.isInteger(n) && n >= field.min && n <= field.max;

  // Comma-separated list: every part must be valid on its own.
  for (const part of value.split(',')) {
    const token = part.trim();
    if (token === '') return 'Empty list item.';

    // `*` or `*/step`
    if (token === '*') continue;
    const stepMatch = token.match(/^(\*|\d+-\d+)\/(\d+)$/);
    if (stepMatch) {
      const step = Number(stepMatch[2] ?? '');
      if (!Number.isInteger(step) || step <= 0) return 'Step must be a positive integer.';
      // A step larger than the field's maximum (e.g. `*/100` for minutes) is
      // out of the advertised range and rejected by many cron parsers.
      if (step > field.max) return `Step is larger than ${field.hint}.`;
      const rangeText = stepMatch[1] ?? '*';
      if (rangeText !== '*') {
        const [a, b] = rangeText.split('-').map(Number);
        if (a === undefined || b === undefined || !inRange(a) || !inRange(b)) {
          return `Out of range (${field.hint}).`;
        }
        if (a > b) return 'Range start is after its end.';
      }
      continue;
    }

    // Range `a-b`
    const rangeMatch = token.match(/^(\d+)-(\d+)$/);
    if (rangeMatch) {
      const a = Number(rangeMatch[1]);
      const b = Number(rangeMatch[2]);
      if (!inRange(a) || !inRange(b)) return `Out of range (${field.hint}).`;
      if (a > b) return 'Range start is after its end.';
      continue;
    }

    // Plain number
    if (/^\d+$/.test(token)) {
      if (!inRange(Number(token))) return `Out of range (${field.hint}).`;
      continue;
    }

    return 'Not a valid cron token.';
  }

  return undefined;
}

/** The sentence every cron error ends with, so the five fields' roles are never a guess. */
const CRON_FIELDS_SENTENCE = 'Cron uses minute, hour, day of month, month and day of week.';

/**
 * The error for one cron field as a sentence a person can act on, such as "Day of week must be 0
 * to 6 (0 is Sunday). Cron uses minute, hour, day of month, month and day of week.", or
 * `undefined` when the field is acceptable.
 */
export function describeCronFieldError(rawValue: string, fieldIndex: number): string | undefined {
  const field = CRON_FIELDS[fieldIndex];
  const error = validateCronField(rawValue, fieldIndex);
  if (!field || error === undefined) return undefined;
  const sunday = fieldIndex === 4 ? ' (0 is Sunday)' : '';
  let message: string;
  if (error.startsWith('Out of range')) {
    message = `${field.name} must be ${field.min} to ${field.max}${sunday}.`;
  } else if (error === 'Required.') {
    message = `${field.name} can't be empty.`;
  } else if (error === 'Empty list item.') {
    message = `${field.name} has an empty item in its list.`;
  } else if (error.startsWith('Step is larger')) {
    message = `${field.name} step must be ${field.max} or less.`;
  } else if (error === 'Step must be a positive integer.') {
    message = `${field.name} step must be a whole number above zero.`;
  } else if (error === 'Range start is after its end.') {
    message = `${field.name} range starts after it ends.`;
  } else {
    message = `${field.name} isn't a valid value. Use a number, a range such as 1-5, a list such as 1,15 or a step such as */5.`;
  }
  return `${message} ${CRON_FIELDS_SENTENCE}`;
}

/** Whether all five cron fields are individually valid. */
export function cronFieldsValid(fields: string[]): boolean {
  return (
    fields.length === 5 &&
    fields.every((value, index) => validateCronField(value, index) === undefined)
  );
}

/** Join five cron fields into a normalized single-space expression. */
export function joinCron(fields: string[]): string {
  return fields.map((field) => field.trim()).join(' ');
}

/** Split a cron expression into exactly five fields, padding with `*` if short. */
export function splitCron(expression: string): [string, string, string, string, string] {
  const parts = expression.trim().split(/\s+/).filter(Boolean);
  // Preserve any overflow (e.g. a 6-field seconds cron) in the last field rather
  // than silently dropping it — the joined field then fails per-field validation
  // so the out-of-contract expression is surfaced instead of quietly truncated.
  const lastField = parts.length > 5 ? parts.slice(4).join(' ') : parts[4];
  return [parts[0] ?? '*', parts[1] ?? '*', parts[2] ?? '*', parts[3] ?? '*', lastField ?? '*'];
}

/** Clamp/parse a `HH:MM` time string into `{ hour, minute }`, defaulting to 00:00. */
export function parseTime(time: string): { hour: number; minute: number } {
  const match = time.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return { hour: 0, minute: 0 };
  const hour = Math.min(23, Math.max(0, Number(match[1])));
  const minute = Math.min(59, Math.max(0, Number(match[2])));
  return { hour, minute };
}

// ---------------------------------------------------------------------------
// Repeats: what each choice lowers to, and which choice a value reopens as.
// ---------------------------------------------------------------------------

type RepeatsOption = { value: ScheduleRepeats; label: string };

/** The Repeats choices offered by default, in the order the field lists them, with their labels. */
export const REPEATS_OPTIONS: readonly RepeatsOption[] = [
  { value: 'daily', label: 'Every day' },
  { value: 'weekdays', label: 'Weekdays' },
  { value: 'weekends', label: 'Weekends' },
  { value: 'custom-days', label: 'Custom days' },
  { value: 'monthly', label: 'Monthly on a day' },
  { value: 'interval', label: 'Every few minutes or hours' },
  { value: 'cron', label: 'Custom cron' },
];

/** The choices a caller asks for by name, because not every scheduler can store them. */
const OPT_IN_REPEATS_OPTIONS: readonly RepeatsOption[] = [
  { value: 'calendar-interval', label: 'Every few days or weeks' },
  { value: 'after-completion', label: 'After completion' },
];

/** The units in `requested` an after-completion repeat can count in, or all of them for none. */
export function afterCompletionUnitsFor(
  requested: readonly ScheduleCalendarUnit[] | undefined,
): readonly ScheduleCalendarUnit[] {
  const units = CALENDAR_UNITS.filter((unit) => requested?.includes(unit));
  return units.length > 0 ? units : CALENDAR_UNITS;
}

/**
 * The choices the Repeats field offers: the ones `requested` names, in its order, or the default
 * ones; then `current` when they leave it out, so the field can always show what it holds.
 */
export function offeredRepeats(
  requested: readonly ScheduleRepeats[] | undefined,
  current: ScheduleRepeats,
): readonly RepeatsOption[] {
  const known = [...REPEATS_OPTIONS, ...OPT_IN_REPEATS_OPTIONS];
  const offered = [...new Set(requested)].flatMap((value) =>
    known.filter((option) => option.value === value),
  );
  const options = offered.length > 0 ? offered : REPEATS_OPTIONS;
  return options.some((option) => option.value === current)
    ? options
    : [...options, ...known.filter((option) => option.value === current)];
}

/**
 * The Custom days choice's label for `days`: a weekly schedule on one weekday names it, "Every
 * Friday"; no day, or several, keep "Custom days".
 */
export function customDaysLabel(days: readonly number[]): string {
  const chosen = WEEKDAYS.filter((day) => days.some((value) => value % 7 === day.value));
  const [only] = chosen;
  return chosen.length === 1 && only !== undefined ? `Every ${only.long}` : 'Custom days';
}

/**
 * The Repeats choices as the field lists them: while Custom days is the choice, its label names a
 * single weekday ({@link customDaysLabel}); any other choice leaves it "Custom days", so a person
 * looking for several days finds it by that name.
 */
export function repeatsOptionsFor(
  draft: {
    readonly repeats: ScheduleRepeats;
    readonly days: readonly number[];
  },
  requested?: readonly ScheduleRepeats[],
): readonly RepeatsOption[] {
  const options = offeredRepeats(requested, draft.repeats);
  if (draft.repeats !== 'custom-days') return options;
  const label = customDaysLabel(draft.days);
  return options.map((option) => (option.value === 'custom-days' ? { ...option, label } : option));
}

/**
 * Everything the fields hold, whichever Repeats choice is showing, so that switching choices keeps
 * what the person already chose. `time` is `HH:MM` on a 24-hour clock; `days` are cron
 * day-of-week numbers (0 = Sunday). A calendar interval and an after-completion repeat share
 * `calendarCount` and `calendarUnit`. `startDate` is what the date field holds, valid or not.
 */
export type ScheduleDraft = {
  repeats: ScheduleRepeats;
  time: string;
  days: number[];
  dayOfMonth: number;
  intervalCount: number;
  intervalUnit: ScheduleIntervalUnit;
  calendarCount: number;
  calendarUnit: ScheduleCalendarUnit;
  startDate: string;
  cron: string;
};

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const WEEKDAY_NUMBERS = [1, 2, 3, 4, 5];
const WEEKEND_NUMBERS = [0, 6];

/** The time zone the browser runs in, or `UTC` when the runtime cannot say. */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** Every IANA time zone the runtime knows, with `UTC` always among them. */
export function availableTimeZones(): string[] {
  let zones: string[] = [];
  try {
    zones = [...Intl.supportedValuesOf('timeZone')];
  } catch {
    zones = [];
  }
  return zones.includes('UTC') ? zones : ['UTC', ...zones];
}

/**
 * The value a builder with no `value` starts from: every day at 9:00 AM in `timeZone`, or the
 * first of `requested` when every day is not one of the choices it offers.
 */
export function defaultScheduleValue(
  timeZone: string = browserTimeZone(),
  requested?: readonly ScheduleRepeats[],
  afterCompletionUnits?: readonly ScheduleCalendarUnit[],
): ScheduleValue {
  const [first = 'daily'] = requested ?? [];
  const repeats = requested?.includes('daily') ? 'daily' : first;
  const draft = { ...baseDraft(timeZone), repeats };
  const [unit = draft.calendarUnit] = afterCompletionUnitsFor(afterCompletionUnits);
  return valueFromDraft(
    repeats === 'after-completion' ? { ...draft, calendarUnit: unit } : draft,
    timeZone,
  );
}

function pad2(n: number): string {
  return n.toString().padStart(2, '0');
}

function sortedUnique(days: readonly number[]): number[] {
  const unique = [...new Set(days)];
  // `toSorted()` is ES2023 and the package targets ES2022, so sort a copy in place.
  unique.sort((a, b) => a - b);
  return unique;
}

function sameDays(days: readonly number[], expected: readonly number[]): boolean {
  const sorted = sortedUnique(days);
  return sorted.length === expected.length && sorted.every((day, index) => day === expected[index]);
}

/** Whether a cron token is a single integer within the inclusive `[min, max]` range. */
function isFixedInRange(token: string, min: number, max: number): boolean {
  if (!/^\d+$/.test(token)) return false;
  const n = Number(token);
  return n >= min && n <= max;
}

/**
 * The days a day-of-week token names, or `undefined` for a token the Repeats choices cannot
 * show: a step, a name, or a day outside 0–6.
 */
function daysOfWeekToken(token: string): number[] | undefined {
  if (token === '*') return [...ALL_DAYS];
  const days: number[] = [];
  for (const part of token.split(',')) {
    const range = part.match(/^(\d+)-(\d+)$/);
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      if (start > end || end > 6) return undefined;
      for (let day = start; day <= end; day += 1) days.push(day);
      continue;
    }
    if (!isFixedInRange(part, 0, 6)) return undefined;
    days.push(Number(part));
  }
  return sortedUnique(days);
}

/** The draft an absent value opens as in `timeZone`, before any value seeds it. */
function baseDraft(timeZone: string): ScheduleDraft {
  return {
    repeats: 'daily',
    time: '09:00',
    days: [...WEEKDAY_NUMBERS],
    dayOfMonth: 1,
    intervalCount: 1,
    intervalUnit: 'hours',
    calendarCount: 1,
    calendarUnit: 'days',
    startDate: todayIsoIn(isKnownTimeZone(timeZone) ? timeZone : undefined),
    cron: '0 9 * * *',
  };
}

/** The Repeats choice a set of days reads as. */
function repeatsForDays(days: readonly number[]): ScheduleRepeats {
  if (sameDays(days, ALL_DAYS)) return 'daily';
  if (sameDays(days, WEEKDAY_NUMBERS)) return 'weekdays';
  if (sameDays(days, WEEKEND_NUMBERS)) return 'weekends';
  return 'custom-days';
}

/**
 * The draft a cron expression opens as: the Repeats choice that would produce it, when one would,
 * and Custom cron otherwise. A step such as `0 *\/6 * * *` stays Custom cron, because "Every 6
 * hours" counts from the start and the step restarts at midnight.
 */
function draftFromCron(expression: string, timeZone: string): ScheduleDraft {
  const fields = splitCron(expression);
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields;
  const draft: ScheduleDraft = { ...baseDraft(timeZone), repeats: 'cron', cron: joinCron(fields) };
  if (!cronFieldsValid(fields)) return draft;
  if (!isFixedInRange(minute, 0, 59) || !isFixedInRange(hour, 0, 23) || month !== '*') {
    return draft;
  }
  const time = `${pad2(Number(hour))}:${pad2(Number(minute))}`;
  if (dayOfMonth === '*') {
    const days = daysOfWeekToken(dayOfWeek);
    if (days === undefined || days.length === 0) return draft;
    return { ...draft, repeats: repeatsForDays(days), time, days };
  }
  if (dayOfWeek === '*' && isFixedInRange(dayOfMonth, 1, 31)) {
    return { ...draft, repeats: 'monthly', time, dayOfMonth: Number(dayOfMonth) };
  }
  return draft;
}

/** The draft a value opens as, and so the Repeats choice it shows. */
export function draftFromValue(value: ScheduleValue): ScheduleDraft {
  if ('every' in value) {
    return {
      ...baseDraft(value.timeZone),
      repeats: 'interval',
      intervalCount: value.every.count,
      intervalUnit: value.every.unit,
    };
  }
  if ('calendarInterval' in value) {
    const { count, unit, startDate } = value.calendarInterval;
    return {
      ...baseDraft(value.timeZone),
      repeats: 'calendar-interval',
      calendarCount: count,
      calendarUnit: unit,
      startDate,
    };
  }
  if ('afterCompletion' in value) {
    const { count, unit } = value.afterCompletion;
    return {
      ...baseDraft(value.timeZone),
      repeats: 'after-completion',
      calendarCount: count,
      calendarUnit: unit,
    };
  }
  return draftFromCron(value.cron, value.timeZone);
}

/** Whether a draft holds a start date that is a real `YYYY-MM-DD` date. */
export function startDateIsValid(draft: ScheduleDraft): boolean {
  return parseIsoDate(draft.startDate) !== null;
}

/** The cron expression a draft's time-of-day choice lowers to; Custom cron is the draft's own. */
export function cronForDraft(draft: ScheduleDraft): string {
  const { hour, minute } = parseTime(draft.time);
  const at = `${minute} ${hour}`;
  switch (draft.repeats) {
    case 'daily':
      return `${at} * * *`;
    case 'weekdays':
      return `${at} * * 1-5`;
    case 'weekends':
      return `${at} * * 0,6`;
    case 'custom-days':
      return `${at} * * ${sortedUnique(draft.days).join(',')}`;
    case 'monthly':
      return `${at} ${Math.min(31, Math.max(1, Math.trunc(draft.dayOfMonth)))} * *`;
    case 'interval':
    case 'calendar-interval':
    case 'after-completion':
    case 'cron':
      return draft.cron;
  }
}

/** The value a draft emits in `timeZone`: a shape of its own for each interval, and else a `cron`. */
export function valueFromDraft(draft: ScheduleDraft, timeZone: string): ScheduleValue {
  if (draft.repeats === 'interval') {
    return { every: { unit: draft.intervalUnit, count: draft.intervalCount }, timeZone };
  }
  const calendar = { unit: draft.calendarUnit, count: draft.calendarCount };
  if (draft.repeats === 'calendar-interval') {
    return { calendarInterval: { ...calendar, startDate: draft.startDate }, timeZone };
  }
  if (draft.repeats === 'after-completion') return { afterCompletion: calendar, timeZone };
  return { cron: cronForDraft(draft), timeZone };
}

// ---------------------------------------------------------------------------
// Read-back sentence — no date library required.
// ---------------------------------------------------------------------------

const PLURAL_DAY_NAMES = [
  'Sundays',
  'Mondays',
  'Tuesdays',
  'Wednesdays',
  'Thursdays',
  'Fridays',
  'Saturdays',
];

/** A day of the month as an English ordinal: 1st, 2nd, 3rd, 4th, 11th to 13th, 21st, 22nd, 23rd. */
function ordinal(day: number): string {
  const teen = day % 100;
  if (teen >= 11 && teen <= 13) return `${day}th`;
  switch (day % 10) {
    case 1:
      return `${day}st`;
    case 2:
      return `${day}nd`;
    case 3:
      return `${day}rd`;
    default:
      return `${day}th`;
  }
}

/** A `HH:MM` time on a 12-hour clock, kept on one line by a no-break space: `9:00 AM`, `12:30 PM`. */
export function formatClockTime(time: string): string {
  const { hour, minute } = parseTime(time);
  const period = hour < 12 ? 'AM' : 'PM';
  const twelveHour = hour % 12 === 0 ? 12 : hour % 12;
  return `${twelveHour}:${pad2(minute)}\u00a0${period}`;
}

/**
 * Reads what a person typed into the At field as a `HH:MM` time on a 24-hour clock, or `undefined`
 * when it is not a time. It accepts `9:00 AM`, `9am`, `930 pm`, `14:30` and `09:00`. A bare hour
 * from 1 to 12 with no AM or PM keeps the period of `previous`, so retyping the hour of `9:00 AM`
 * as `10` reads as 10:00 AM; a leading zero, 0 or an hour above 12 reads as a 24-hour time.
 */
export function parseClockText(text: string, previous: string): string | undefined {
  const match = text
    .trim()
    .toLowerCase()
    .match(/^(\d{1,2})(?::?(\d{2}))?\s*(?:([ap])\.?(?:m\.?)?)?$/);
  if (!match) return undefined;
  const typedHour = Number(match[1]);
  const minute = match[2] === undefined ? 0 : Number(match[2]);
  if (minute > 59 || typedHour > 23) return undefined;
  const period = match[3];
  let hour = typedHour;
  if (period !== undefined) {
    if (typedHour < 1 || typedHour > 12) return undefined;
    hour = (typedHour % 12) + (period === 'p' ? 12 : 0);
  } else if (
    typedHour >= 1 &&
    typedHour <= 12 &&
    !(match[1]!.length === 2 && match[1]!.startsWith('0'))
  ) {
    hour = (typedHour % 12) + (parseTime(previous).hour >= 12 ? 12 : 0);
  }
  return `${pad2(hour)}:${pad2(minute)}`;
}

const zoneNameCache = new Map<string, string>();

/**
 * A time zone's name as a person reads it, in sentence case, such as `Pacific time`, falling back
 * to the IANA name when the runtime has no better one. UTC reads as `UTC`.
 */
export function timeZoneDisplayName(timeZone: string): string {
  if (timeZone === 'UTC' || timeZone === 'Etc/UTC') return 'UTC';
  const cached = zoneNameCache.get(timeZone);
  if (cached !== undefined) return cached;
  let resolved = timeZone;
  try {
    const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longGeneric' })
      .formatToParts(new Date())
      .find((part) => part.type === 'timeZoneName')?.value;
    if (name !== undefined && !name.startsWith('GMT'))
      resolved = name.replace(/ (?:Standard |Daylight )?Time$/, ' time');
  } catch {
    resolved = timeZone;
  }
  zoneNameCache.set(timeZone, resolved);
  return resolved;
}

/** The city a zone is named for, such as `Los Angeles` for `America/Los_Angeles`. */
function timeZoneCity(timeZone: string): string {
  return (timeZone.split('/').at(-1) ?? timeZone).replaceAll('_', ' ');
}

/**
 * How the Time zone field names a zone: its sentence-case name and its city, such as
 * `Central time, Chicago`. A zone with no better name than its IANA id, and UTC, read as they are.
 */
export function timeZoneOptionLabel(timeZone: string): string {
  const name = timeZoneDisplayName(timeZone);
  if (name === 'UTC') return name;
  if (name === timeZone) return timeZone.replaceAll('_', ' ');
  return `${name}, ${timeZoneCity(timeZone)}`;
}

/**
 * A zone's offset from UTC right now, such as `UTC−6` (with a true minus sign), `UTC+5:30` or
 * `UTC±0`. An unknown zone has no offset and reads as an empty string.
 */
export function timeZoneOffsetLabel(timeZone: string, at: Date = new Date()): string {
  try {
    const offset = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'shortOffset' })
      .formatToParts(at)
      .find((part) => part.type === 'timeZoneName')?.value;
    if (offset === undefined) return '';
    const match = /^GMT(?:([+\-\u2212])(\d{1,2})(?::(\d{2}))?)?$/.exec(offset);
    if (!match) return '';
    const [, sign, hours, minutes] = match;
    if (sign === undefined || hours === undefined) return 'UTC±0';
    if (Number(hours) === 0 && !minutes) return 'UTC±0';
    return `UTC${sign === '+' ? '+' : '\u2212'}${Number(hours)}${minutes ? `:${minutes}` : ''}`;
  } catch {
    return '';
  }
}

/**
 * The zones the Time zone list shows before anything is typed, after the zone already chosen.
 * Typing searches every zone.
 */
export const COMMON_TIME_ZONES: readonly string[] = [
  'America/Chicago',
  'America/Mexico_City',
  'America/Los_Angeles',
  'America/Denver',
  'UTC',
  'America/New_York',
  'Europe/London',
  'Europe/Paris',
  'Asia/Kolkata',
  'Asia/Tokyo',
  'Australia/Sydney',
];

/** How many zones the Time zone list shows at once. */
export const TIME_ZONE_VISIBLE_COUNT = 5;

/**
 * `zones` in the order the Time zone list shows them: the chosen zone first, then the common
 * zones, then the rest by name.
 */
export function orderTimeZones(zones: readonly string[], chosen: string): string[] {
  const available = new Set(zones);
  const leading: string[] = [];
  for (const zone of [chosen, ...COMMON_TIME_ZONES]) {
    if (available.has(zone) && !leading.includes(zone)) leading.push(zone);
  }
  const rest = zones
    .filter((zone) => !leading.includes(zone))
    .sort((a, b) => timeZoneOptionLabel(a).localeCompare(timeZoneOptionLabel(b)));
  return [...leading, ...rest];
}

/**
 * The days a Custom days choice runs on, Monday first: "Mondays" for one day, and "Monday and
 * Friday" or "Monday, Wednesday and Friday" for more.
 */
function listDays(days: readonly number[]): string {
  const chosen = WEEKDAYS.filter((day) => days.includes(day.value));
  if (chosen.length === 1) return PLURAL_DAY_NAMES[chosen[0]?.value ?? 0] ?? '';
  const names = chosen.map((day) => day.long);
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** What a choice repeats on, before "at <time>". */
function describeDays(draft: ScheduleDraft): string {
  switch (draft.repeats) {
    case 'weekdays':
      return 'Weekdays';
    case 'weekends':
      return 'Weekends';
    case 'custom-days':
      return listDays(draft.days);
    case 'monthly':
      return `Monthly on the ${ordinal(draft.dayOfMonth)}`;
    default:
      return 'Every day';
  }
}

/** A `YYYY-MM-DD` date as `November 9, 2026`; anything else as it is. */
function describeDate(date: string): string {
  const parsed = parseIsoDate(date);
  if (parsed === null) return date;
  return parsed.toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' });
}

/** `Every day` or `Every 3 days`. */
function describeEvery(count: number, unit: ScheduleIntervalUnit | ScheduleCalendarUnit): string {
  return `Every ${count === 1 ? unit.slice(0, -1) : countedUnit(count, unit)}`;
}

/**
 * The schedule read back as a sentence, such as "Weekdays at 9:00 AM Pacific time". An interval
 * reads as "Every 7 hours", a calendar interval as "Every 3 days from November 9, 2026" and an
 * after-completion repeat as "90 days after completion"; a cron no choice produces reads as the
 * expression and its zone.
 */
export function describeSchedule(value: ScheduleValue): string {
  if ('every' in value) return describeEvery(value.every.count, value.every.unit);
  if ('calendarInterval' in value) {
    const { count, unit, startDate } = value.calendarInterval;
    return `${describeEvery(count, unit)} from ${describeDate(startDate)}`;
  }
  if ('afterCompletion' in value) {
    const { count, unit } = value.afterCompletion;
    return `${countedUnit(count, unit)} after completion`;
  }
  const zone = timeZoneDisplayName(value.timeZone);
  const draft = draftFromCron(value.cron, value.timeZone);
  if (draft.repeats === 'cron') return `Cron ${draft.cron} in ${zone}`;
  return `${describeDays(draft)} at ${formatClockTime(draft.time)} ${zone}`;
}

/** One field of a schedule read back as the builder's own fields name it: its label and its value. */
export type ScheduleFieldSummary = {
  /** The label the builder's field carries: `Repeats`, `At`, `Time zone`. */
  label: string;
  /** The value that field shows, such as `Every day`, `9:00 AM` or `Central time`. */
  value: string;
  /** Whether the value is code (a cron expression), which a page sets in monospace. */
  code?: boolean;
};

/**
 * A schedule read as the fields the builder asks it in, so a page that shows a saved schedule says
 * it in the builder's words: `Repeats` (`Every day`), then the field that choice asks next (`At`,
 * `Days`, `Day of month`, `Every`, `Starting`, `After completion`, `Cron expression`), then `Time zone` for every choice that is
 * read in one. An interval has no zone of its own, so it has no `Time zone` row.
 */
export function describeScheduleFields(value: ScheduleValue): ScheduleFieldSummary[] {
  const draft = draftFromValue(value);
  const repeats =
    repeatsOptionsFor(draft).find((option) => option.value === draft.repeats)?.label ?? '';
  const rows: ScheduleFieldSummary[] = [{ label: 'Repeats', value: repeats }];
  switch (draft.repeats) {
    case 'interval':
      rows.push({
        label: 'Every',
        value: countedUnit(draft.intervalCount, draft.intervalUnit),
      });
      return rows;
    case 'calendar-interval':
      rows.push({ label: 'Every', value: countedUnit(draft.calendarCount, draft.calendarUnit) });
      rows.push({ label: 'Starting', value: describeDate(draft.startDate) });
      break;
    case 'after-completion':
      rows.push({
        label: 'After completion',
        value: countedUnit(draft.calendarCount, draft.calendarUnit),
      });
      break;
    case 'cron':
      rows.push({ label: 'Cron expression', value: draft.cron, code: true });
      break;
    case 'custom-days':
      // One weekday is named by Repeats itself ("Every Friday"); several are listed under Days.
      if (repeats === 'Custom days') rows.push({ label: 'Days', value: listDays(draft.days) });
      rows.push({ label: 'At', value: formatClockTime(draft.time) });
      break;
    case 'monthly':
      rows.push({ label: 'Day of month', value: String(draft.dayOfMonth) });
      rows.push({ label: 'At', value: formatClockTime(draft.time) });
      break;
    default:
      rows.push({ label: 'At', value: formatClockTime(draft.time) });
  }
  rows.push({ label: 'Time zone', value: timeZoneDisplayName(value.timeZone) });
  return rows;
}
