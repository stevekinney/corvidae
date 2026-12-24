import { describe, expect, test } from 'bun:test';

import type { GanttBar, GanttRow } from '../../components/chart.types.ts';
import { createElapsedAxis, createTimeAxis, formatDuration } from './gantt-axis.ts';
import { assignLanes, createGanttModel } from './gantt-model.ts';

const HOUR = 3_600_000;
const bar = (id: string, start: GanttBar['start'], end: GanttBar['end']): GanttBar => ({
  id,
  label: id,
  start,
  end,
  status: 'succeeded',
});
const rows = (...bars: GanttBar[]): GanttRow[] => [{ id: 'row', label: 'Row', bars }];
const elapsed = (...bars: GanttBar[]) =>
  createGanttModel({ rows: rows(...bars), scale: 'elapsed', timeZone: 'UTC' });
const time = (timeZone: string, ...bars: GanttBar[]) =>
  createGanttModel({ rows: rows(...bars), scale: 'time', timeZone });

describe('assignLanes', () => {
  const lanes = (...spans: Array<[number, number]>) =>
    assignLanes(spans.map(([start, end]) => ({ start, end })));

  test('separates spans that overlap and shares a lane between those that do not', () => {
    expect(lanes([0, 10], [5, 15])).toEqual([0, 1]);
    expect(lanes([0, 10], [20, 30])).toEqual([0, 0]);
    expect(lanes([0, 10], [10, 20])).toEqual([0, 0]);
    expect(lanes([0, 30], [5, 10], [12, 20])).toEqual([0, 1, 1]);
  });

  test('keeps an instant off a bar it falls inside, and two instants apart', () => {
    expect(lanes([0, 10], [5, 5])).toEqual([0, 1]);
    expect(lanes([5, 5], [5, 5])).toEqual([0, 1]);
    expect(lanes([5, 5], [5, 9])).toEqual([0, 0]);
  });
});

describe('elapsed scale', () => {
  test('labels the axis from zero to a round end', () => {
    const axis = createElapsedAxis(95_000);
    expect(axis.ticks.map((tick) => tick.label)).toEqual([
      '0',
      '30 s',
      '1 min',
      '1 min 30 s',
      '2 min',
    ]);
    expect(axis.maximum).toBe(120_000);
  });

  test('gives an axis some width when every bar is at zero', () => {
    expect(createElapsedAxis(0).maximum).toBeGreaterThan(0);
  });

  test('counts days past half a day a tick', () => {
    expect(createElapsedAxis(90 * 24 * HOUR).ticks.at(-1)!.label).toBe('100 d');
  });

  test.each([
    [0, '0'],
    [250, '250 ms'],
    [1_500, '1.5 s'],
    [HOUR + 120_000 + 5_000, '1 h 2 min 5 s'],
  ])('writes %d milliseconds as %s', (value, text) => {
    expect(formatDuration(value)).toBe(text);
  });

  test('places bars as percentages of the axis', () => {
    const [first] = elapsed(bar('a', 1_000, 3_000), bar('b', 0, 4_000)).bars.slice(1);
    expect([first!.start, first!.size]).toEqual([25, 50]);
  });
});

describe('time scale', () => {
  const values = (start: string, end: string) => [Date.parse(start), Date.parse(end)] as const;
  // The words between a date and its time, and the kind of space before AM, differ between ICU
  // builds.
  const spoken = (date: string, clock: string, zone: string): RegExp =>
    new RegExp(`^${date}\\D+${clock}\\s+(?:AM|PM)\\s+${zone}$`);

  test('reads times in the named zone, UTC by default, with the zone named', () => {
    const [item] = time(
      'America/Denver',
      bar('a', '2026-06-01T15:00:00Z', '2026-06-01T16:00:00Z'),
    ).bars;
    expect(item!.startText).toMatch(spoken('Jun 1, 2026', '9:00', 'MDT'));
    expect(item!.endText).toMatch(spoken('Jun 1, 2026', '10:00', 'MDT'));
  });

  test('accepts Date values and offsets', () => {
    const [item] = time(
      'UTC',
      bar('a', new Date('2026-06-01T15:00:00Z'), '2026-06-01T18:00+02:00'),
    ).bars;
    expect(item!.startText).toMatch(spoken('Jun 1, 2026', '3:00', 'UTC'));
    expect(item!.endText).toMatch(spoken('Jun 1, 2026', '4:00', 'UTC'));
  });

  test('tells a task that starts and ends on one day apart by its times', () => {
    const [item] = time('UTC', bar('a', '2026-06-01T09:00:00Z', '2026-06-01T17:30:00Z')).bars;
    expect(item!.startText).not.toBe(item!.endText);
    expect(item!.size).toBeGreaterThan(0);
  });

  test('skips the hour a spring-forward change removes', () => {
    const [start, end] = values('2026-03-08T06:00:00Z', '2026-03-08T09:00:00Z');
    const axis = createTimeAxis(start, end, 'America/New_York', [start, end]);
    expect(axis.ticks.map((tick) => tick.label.replace(/\s/g, ' '))).toEqual([
      '1:00 AM',
      '3:00 AM',
      '4:00 AM',
      '5:00 AM',
    ]);
  });

  test('measures a bar across the change by the time that passed', () => {
    // 1:00 AM EST to 4:00 AM EDT is two hours, not three.
    const model = time(
      'America/New_York',
      bar('a', '2026-03-08T06:00:00Z', '2026-03-08T08:00:00Z'),
      bar('b', '2026-03-08T06:00:00Z', '2026-03-08T07:00:00Z'),
    );
    const [short, long] = model.bars;
    expect(long!.startText).toMatch(spoken('Mar 8, 2026', '1:00', 'EST'));
    expect(long!.endText).toMatch(spoken('Mar 8, 2026', '4:00', 'EDT'));
    expect(long!.size).toBeCloseTo(short!.size * 2, 5);
  });

  test('puts day ticks at local midnight across the change', () => {
    const [start, end] = values('2026-03-07T12:00:00Z', '2026-03-10T12:00:00Z');
    const axis = createTimeAxis(start, end, 'America/New_York', [start, end]);
    expect(axis.ticks.map((tick) => new Date(tick.value).toISOString())).toEqual([
      '2026-03-07T05:00:00.000Z',
      '2026-03-08T05:00:00.000Z',
      '2026-03-09T04:00:00.000Z',
      '2026-03-10T04:00:00.000Z',
      '2026-03-11T04:00:00.000Z',
    ]);
  });

  test('keeps the repeated hour of a fall-back change apart in words', () => {
    const [item] = time(
      'America/New_York',
      bar('a', '2026-11-01T05:30Z', '2026-11-01T06:30Z'),
    ).bars;
    expect(item!.startText).toMatch(spoken('Nov 1, 2026', '1:30', 'EDT'));
    expect(item!.endText).toMatch(spoken('Nov 1, 2026', '1:30', 'EST'));
  });

  test('draws an axis around bars at one instant', () => {
    const model = time('UTC', bar('a', '2026-06-01T09:00:00Z', '2026-06-01T09:00:00Z'));
    expect(model.bars[0]!.size).toBe(0);
    expect(model.ticks.length).toBeGreaterThan(1);
  });

  test('covers bars years apart', () => {
    const model = time('UTC', bar('a', '1999-02-01T00:00Z', '2026-07-01T00:00Z'));
    expect(model.ticks.length).toBeGreaterThan(1);
    expect(model.ticks.length).toBeLessThanOrEqual(5);
    expect(model.ticks[0]!.position).toBe(0);
    expect(model.ticks.at(-1)!.position).toBe(100);
  });
});

describe('errors', () => {
  test.each<[string, GanttBar]>([
    ['end-before-start', bar('deploy', 5, 4)],
    ['missing-end', bar('deploy', 5, undefined as unknown as number)],
    ['invalid-start', bar('deploy', -1, 4)],
    ['invalid-end', bar('deploy', 1, Number.NaN)],
    ['unknown-status', { ...bar('deploy', 1, 2), status: 'lost' as 'failed' }],
  ])('throws rule=%s naming the bar', (rule, broken) => {
    expect(() => elapsed(broken)).toThrow(new RegExp(`rule=${rule} .*bar="deploy"`));
  });

  test.each([
    ['a date-time with no offset', '2026-06-01T09:00:00'],
    ['a date alone', '2026-06-01'],
    ['a number', 5],
    ['an invalid Date', new Date('nonsense')],
  ])('refuses %s on the time scale', (_, start) => {
    expect(() => time('UTC', bar('deploy', start, '2026-06-02T00:00Z'))).toThrow(
      /rule=invalid-start .*bar="deploy"/,
    );
  });

  test('refuses an unknown time zone, an empty row and repeated ids', () => {
    expect(() => time('Mars/Base', bar('a', '2026-06-01T00:00Z', '2026-06-02T00:00Z'))).toThrow(
      'rule=invalid-time-zone',
    );
    expect(() => elapsed()).toThrow('rule=empty-row');
    expect(() => elapsed(bar('a', 0, 1), bar('a', 1, 2))).toThrow('rule=duplicate-bar-id');
    expect(() =>
      createGanttModel({
        rows: [...rows(bar('a', 0, 1)), ...rows(bar('b', 0, 1))],
        scale: 'elapsed',
        timeZone: 'UTC',
      }),
    ).toThrow('rule=duplicate-row-id');
  });
});

test('lists the statuses in use in their own order', () => {
  const model = elapsed(
    { ...bar('a', 0, 1), status: 'failed' },
    { ...bar('b', 1, 2), status: 'pending' },
  );
  expect(model.statuses).toEqual(['pending', 'failed']);
});

describe('the time axis around clock changes', () => {
  const zones = [
    'UTC',
    'Asia/Kolkata',
    'America/New_York',
    'Europe/Berlin',
    'America/Havana',
    // These change at midnight, so a day starts at 1:00.
    'America/Santiago',
    'Africa/Cairo',
    'Asia/Beirut',
    // A half-hour change, and both southern-hemisphere directions.
    'Australia/Lord_Howe',
    'Pacific/Auckland',
  ];
  const MINUTES = 60_000;
  const offsets = [-25 * HOUR, -HOUR, -10 * MINUTES, -1, 0, 10 * MINUTES, HOUR, 3 * HOUR];
  const durations = [0, 90_000, 10 * MINUTES, HOUR, 6 * HOUR, 25 * HOUR, 72 * HOUR, 960 * HOUR];

  /** The instants of 2026 at which the zone's offset changes, or a plain one if it never does. */
  function changes(timeZone: string): number[] {
    const format = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' });
    const offset = (instant: number): string =>
      format.formatToParts(instant).find((part) => part.type === 'timeZoneName')!.value;
    const found: number[] = [];
    const quarter = 15 * MINUTES;
    for (let at = Date.UTC(2026, 0, 1); at < Date.UTC(2027, 0, 1); at += 24 * HOUR) {
      if (offset(at) === offset(at + 24 * HOUR)) continue;
      let instant = at + quarter;
      while (offset(instant) === offset(at)) instant += quarter;
      found.push(instant);
    }
    return found.length > 0 ? found : [Date.UTC(2026, 2, 8, 7)];
  }

  test.each(zones)('keeps every bar on the axis and the ticks in order in %s', (timeZone) => {
    const broken: string[] = [];
    for (const change of changes(timeZone)) {
      for (const offset of offsets) {
        for (const duration of durations) {
          const start = change + offset;
          const model = time(timeZone, bar('a', new Date(start), new Date(start + duration)));
          const [item] = model.bars;
          const positions = model.ticks.map((tick) => tick.position);
          const ordered = positions.every((at, index) => index === 0 || at > positions[index - 1]!);
          const unique = new Set(model.ticks.map((tick) => tick.label)).size === positions.length;
          if (item!.start >= 0 && item!.start + item!.size <= 100 + 1e-9 && ordered && unique) {
            continue;
          }
          broken.push(
            `${new Date(start).toISOString()} +${duration / MINUTES}min: ${item!.start.toFixed(1)}% ${model.ticks.map((tick) => tick.label).join(' | ')}`,
          );
        }
      }
    }
    expect(broken.slice(0, 5)).toEqual([]);
  });
});
