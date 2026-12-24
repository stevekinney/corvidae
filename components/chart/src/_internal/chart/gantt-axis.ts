/**
 * The time axis of a Gantt chart: ticks and text for elapsed milliseconds, and for instants read
 * in a named time zone. Calendar boundaries come from the zone's wall clock through `Intl`, never
 * from adding 24 hours, so a day that a daylight saving change shortens or lengthens stays a day.
 */

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Most ticks an axis draws, so their labels have room. */
const MAXIMUM_TICKS = 5;

export type GanttAxis = {
  minimum: number;
  maximum: number;
  ticks: Array<{ value: number; label: string }>;
  /** A bar's start or end in words. */
  formatValue: (value: number) => string;
};

/** `1 h 2 min 5 s`, leaving out the units that are zero. */
export function formatDuration(milliseconds: number): string {
  if (milliseconds === 0) return '0';
  if (milliseconds < SECOND) return `${Number(milliseconds.toFixed(2))} ms`;
  // Whole milliseconds, so floating-point remainders never carry into the seconds.
  let rest = Math.round(milliseconds);
  const parts: string[] = [];
  for (const [size, unit] of [
    [DAY, 'd'],
    [HOUR, 'h'],
    [MINUTE, 'min'],
  ] as const) {
    const count = Math.floor(rest / size);
    rest -= count * size;
    if (count > 0) parts.push(`${count} ${unit}`);
  }
  if (rest > 0) parts.push(`${rest / SECOND} s`);
  return parts.join(' ');
}

const ELAPSED_STEPS = [
  1,
  2,
  5,
  10,
  20,
  50,
  100,
  200,
  500,
  ...[1, 2, 5, 10, 15, 30].map((count) => count * SECOND),
  ...[1, 2, 5, 10, 15, 30].map((count) => count * MINUTE),
  ...[1, 2, 3, 6, 12].map((count) => count * HOUR),
];

/** An axis from zero to the first round step at or past `end`. */
export function createElapsedAxis(end: number): GanttAxis {
  const span = end > 0 ? end : SECOND;
  const intervals = MAXIMUM_TICKS - 1;
  let step = ELAPSED_STEPS.find((candidate) => span / candidate <= intervals);
  // Past half a day a tick, whole days by 1, 2 and 5.
  for (let power = 1; step === undefined; power *= 10) {
    step = [1, 2, 5].map((count) => count * power * DAY).find((size) => span / size <= intervals);
  }
  const count = Math.max(1, Math.ceil(span / step));
  return {
    minimum: 0,
    maximum: count * step,
    ticks: Array.from({ length: count + 1 }, (_, index) => ({
      value: index * step,
      label: formatDuration(index * step),
    })),
    formatValue: formatDuration,
  };
}

/** The clock of one time zone: `wall` times are the zone's calendar fields written as if UTC. */
export function createZoneClock(timeZone: string) {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    era: 'short',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  const toWall = (instant: number): number => {
    const fields = new Map(format.formatToParts(instant).map((part) => [part.type, part.value]));
    const read = (name: Intl.DateTimeFormatPartTypes): number => Number(fields.get(name));
    const year = fields.get('era') === 'BC' ? 1 - read('year') : read('year');
    const wall = new Date(0);
    wall.setUTCFullYear(year, read('month') - 1, read('day'));
    wall.setUTCHours(read('hour'), read('minute'), read('second'));
    return wall.getTime() + (((instant % SECOND) + SECOND) % SECOND);
  };
  /**
   * The first instant the zone's clock shows `wall`. A time that a daylight saving change skips
   * gives the instant of the change, the first one past it: a day that starts at 1:00 AM keeps its
   * tick, and no tick lands after a bar it belongs before.
   */
  const fromWall = (wall: number): number => {
    const candidates = [wall - DAY, wall + DAY].map((near) => wall - (toWall(near) - near));
    const shown = candidates.filter((instant) => toWall(instant) === wall);
    if (shown.length > 0) return Math.min(...shown);
    let before = Math.min(...candidates);
    let after = Math.max(...candidates);
    while (after - before > 1) {
      const middle = Math.floor((before + after) / 2);
      if (toWall(middle) < wall) before = middle;
      else after = middle;
    }
    return after;
  };
  return { toWall, fromWall };
}

type TimeStep =
  { unit: 'clock'; size: number } | { unit: 'day'; size: number } | { unit: 'month'; size: number };

const TIME_STEPS: TimeStep[] = [
  ...ELAPSED_STEPS.map((size): TimeStep => ({ unit: 'clock', size })),
  ...[1, 2, 7, 14].map((size): TimeStep => ({ unit: 'day', size })),
  ...[1, 2, 3, 6].map((size): TimeStep => ({ unit: 'month', size })),
  ...[1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 5000, 10000].map((years): TimeStep => ({
    unit: 'month',
    size: years * 12,
  })),
];

/** Wall times at `step`, from the boundary at or before `wall` onwards. */
function wallBoundaries(wall: number, step: TimeStep): (index: number) => number {
  if (step.unit === 'month') {
    const date = new Date(wall);
    const months = date.getUTCFullYear() * 12 + date.getUTCMonth();
    const first = Math.floor(months / step.size) * step.size;
    return (index) => {
      const boundary = new Date(0);
      boundary.setUTCFullYear(0, first + index * step.size, 1);
      return boundary.getTime();
    };
  }
  const size = step.unit === 'day' ? step.size * DAY : step.size;
  // Weeks start on Monday; 5 January 1970 was one.
  const origin = step.unit === 'day' && step.size % 7 === 0 ? 4 * DAY : 0;
  const first = Math.floor((wall - origin) / size) * size + origin;
  return (index) => first + index * size;
}

/** The ticks that cover `start` to `end` at `step`, or `undefined` when there are too many. */
function ticksAt(
  clock: ReturnType<typeof createZoneClock>,
  start: number,
  end: number,
  step: TimeStep,
): number[] | undefined {
  const approximate =
    step.unit === 'clock' ? step.size : step.size * (step.unit === 'day' ? DAY : 30 * DAY);
  if ((end - start) / approximate > MAXIMUM_TICKS) return undefined;
  const wallAt = wallBoundaries(clock.toWall(start), step);
  const ticks: number[] = [];
  for (let index = 0, asked = 0; asked < MAXIMUM_TICKS * 3; index++, asked++) {
    const instant = clock.fromWall(wallAt(index));
    if (instant === ticks.at(-1)) {
      // Every skipped boundary is this same instant, so go on from the first one past the change.
      const past = (clock.toWall(instant) - wallAt(0)) / (wallAt(1) - wallAt(0));
      index = Math.max(index, Math.ceil(past) - 1);
      continue;
    }
    if (instant <= start) ticks.length = 0;
    ticks.push(instant);
    if (instant >= end && ticks.length > 1) {
      return ticks.length <= MAXIMUM_TICKS ? ticks : undefined;
    }
  }
  return undefined;
}

function tickFormatOptions(
  step: TimeStep,
  crossesDays: boolean,
  crossesYears: boolean,
): Intl.DateTimeFormatOptions {
  if (step.unit === 'month') {
    return step.size >= 12 ? { year: 'numeric' } : { month: 'short', year: 'numeric' };
  }
  const date: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
    ...(crossesYears && { year: 'numeric' }),
  };
  if (step.unit === 'day') return date;
  return {
    ...(crossesDays && date),
    hour: 'numeric',
    minute: '2-digit',
    ...(step.size < MINUTE && { second: '2-digit' }),
    ...(step.size < SECOND && { fractionalSecondDigits: 3 }),
  };
}

/** An axis from the round boundary before `start` to the one after `end`, read in `timeZone`. */
export function createTimeAxis(
  start: number,
  end: number,
  timeZone: string,
  values: readonly number[],
  locale = 'en-US',
): GanttAxis {
  const clock = createZoneClock(timeZone);
  // Every bar at one instant still needs an axis with some width.
  const last = end > start ? end : start + MINUTE;
  let found: { step: TimeStep; ticks: number[] } | undefined;
  for (const step of TIME_STEPS) {
    const ticks = ticksAt(clock, start, last, step);
    if (!ticks) continue;
    found = { step, ticks };
    break;
  }
  const { step, ticks } = found ?? { step: TIME_STEPS.at(-1)!, ticks: [start, last] };
  const minimum = ticks[0]!;
  const maximum = ticks.at(-1)!;
  const dayOf = (instant: number): number => Math.floor(clock.toWall(instant) / DAY);
  const yearOf = (instant: number): number => new Date(clock.toWall(instant)).getUTCFullYear();
  const tickFormat = new Intl.DateTimeFormat(locale, {
    timeZone,
    ...tickFormatOptions(
      step,
      dayOf(minimum) !== dayOf(maximum),
      yearOf(minimum) !== yearOf(maximum),
    ),
  });
  // The zone's short name keeps the two 1:30s of a day with a repeated hour apart.
  const valueFormat = new Intl.DateTimeFormat(locale, {
    timeZone,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(values.some((value) => value % MINUTE !== 0) && { second: '2-digit' }),
    ...(values.some((value) => value % SECOND !== 0) && { fractionalSecondDigits: 3 }),
    timeZoneName: 'short',
  });
  return {
    minimum,
    maximum,
    ticks: ticks.map((value) => ({
      value,
      // A wrapped label breaks after the date, never between a time and its AM or PM.
      label: tickFormat.format(value).replace(/ (?=[AP]M$)/, '\u00a0'),
    })),
    formatValue: (value) => valueFormat.format(value),
  };
}
