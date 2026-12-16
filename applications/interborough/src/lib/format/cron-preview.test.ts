/**
 * Coverage for `computeNextFires` (split out of `./index.test.ts` alongside
 * `./cron-preview.ts` — see that module's doc for why). Runs under
 * `TZ=UTC` (`package.json`'s `test` script). Each value names its own zone,
 * which cron-parser reads the expression in; most fixtures below use `UTC`.
 */
import { describe, expect, test } from 'bun:test';

import { getNextCronOccurrence } from '@lostgradient/weft/client';

import { computeNextFires } from './cron-preview.ts';

describe('computeNextFires', () => {
  test('interval mode: every N minutes, evenly spaced from `from`', () => {
    const from = new Date('2026-07-20T10:05:00.000Z');
    const fires = computeNextFires(
      { every: { unit: 'minutes', count: 15 }, timeZone: 'UTC' },
      3,
      from,
    );

    expect(fires.map((fire) => fire.id)).toEqual([
      '2026-07-20T10:20:00.000Z',
      '2026-07-20T10:35:00.000Z',
      '2026-07-20T10:50:00.000Z',
    ]);
    expect(fires.every((fire) => fire.label.length > 0)).toBe(true);
  });

  test('interval mode: every N hours scales the step, so every 7 hours is exact', () => {
    const from = new Date('2026-07-20T00:00:00.000Z');
    const fires = computeNextFires(
      { every: { unit: 'hours', count: 7 }, timeZone: 'UTC' },
      4,
      from,
    );
    expect(fires.map((fire) => fire.id)).toEqual([
      '2026-07-20T07:00:00.000Z',
      '2026-07-20T14:00:00.000Z',
      '2026-07-20T21:00:00.000Z',
      '2026-07-21T04:00:00.000Z',
    ]);
  });

  test('cron mode: reads the expression in the value time zone and labels fires there', () => {
    // 2026-07-20 is a Monday; 9:00 AM Pacific Daylight Time is 16:00 UTC.
    const from = new Date('2026-07-20T00:00:00.000Z');
    const fires = computeNextFires(
      { cron: '0 9 * * 1-5', timeZone: 'America/Los_Angeles' },
      2,
      from,
    );

    expect(fires.map((fire) => fire.id)).toEqual([
      '2026-07-20T16:00:00.000Z',
      '2026-07-21T16:00:00.000Z',
    ]);
    // The weekday, month and day read without a comma between them, and the hour has no leading zero.
    expect(fires[0]?.label).toMatch(/^Mon Jul 20, 9:00\sAM$/);
  });

  test('design correction 2, row 65q: with `zone`, a cron fire names its zone after the time, and an interval names none', () => {
    const from = new Date('2026-11-02T12:00:00.000Z');
    const fires = computeNextFires({ cron: '0 11 * * 5', timeZone: 'America/Chicago' }, 3, from, {
      zone: true,
    });
    expect(fires.map((fire) => fire.label.replace(/\s/g, ' '))).toEqual([
      'Fri Nov 6, 11:00 AM CST',
      'Fri Nov 13, 11:00 AM CST',
      'Fri Nov 20, 11:00 AM CST',
    ]);
    const every = computeNextFires(
      { every: { count: 2, unit: 'hours' }, timeZone: 'America/Chicago' },
      1,
      from,
      { zone: true },
    );
    expect(every[0]?.label).not.toMatch(/CST/);
  });

  test('cron mode: daily at a fixed time', () => {
    const from = new Date('2026-07-20T10:00:00.000Z');
    const fires = computeNextFires({ cron: '0 9 * * *', timeZone: 'UTC' }, 3, from);

    expect(fires.map((fire) => fire.id)).toEqual([
      '2026-07-21T09:00:00.000Z',
      '2026-07-22T09:00:00.000Z',
      '2026-07-23T09:00:00.000Z',
    ]);
  });

  test('cron mode: previews in the viewer’s zone and shows the schedule clock alongside', () => {
    const fires = computeNextFires(
      { cron: '0 9 * * *', timeZone: 'UTC' },
      3,
      new Date('2026-11-02T16:46:00.000Z'),
      { previewTimeZone: 'America/Chicago' },
    );

    expect(fires).toEqual([
      { id: '2026-11-03T09:00:00.000Z', label: 'Tue Nov 3, 3:00\u00a0AM (9:00\u00a0AM UTC)' },
      { id: '2026-11-04T09:00:00.000Z', label: 'Wed Nov 4, 3:00\u00a0AM (9:00\u00a0AM UTC)' },
      { id: '2026-11-05T09:00:00.000Z', label: 'Thu Nov 5, 3:00\u00a0AM (9:00\u00a0AM UTC)' },
    ]);
  });

  test('cron mode: the preview uses the viewer’s calendar day across midnight', () => {
    const fires = computeNextFires(
      { cron: '0 1 * * *', timeZone: 'UTC' },
      1,
      new Date('2026-11-02T16:46:00.000Z'),
      { previewTimeZone: 'America/Chicago' },
    );

    expect(fires).toEqual([
      { id: '2026-11-03T01:00:00.000Z', label: 'Mon Nov 2, 7:00\u00a0PM (1:00\u00a0AM UTC)' },
    ]);
  });

  test('cron mode: the monthly preview shows the viewer time and the familiar Pacific zone name', () => {
    const fires = computeNextFires(
      { cron: '0 9 1 * *', timeZone: 'America/Los_Angeles' },
      3,
      new Date('2026-11-02T16:46:00.000Z'),
      { previewTimeZone: 'America/Chicago' },
    );

    expect(fires).toEqual([
      { id: '2026-12-01T17:00:00.000Z', label: 'Tue Dec 1, 11:00\u00a0AM (9:00\u00a0AM Pacific)' },
      { id: '2027-01-01T17:00:00.000Z', label: 'Fri Jan 1, 11:00\u00a0AM (9:00\u00a0AM Pacific)' },
      { id: '2027-02-01T17:00:00.000Z', label: 'Mon Feb 1, 11:00\u00a0AM (9:00\u00a0AM Pacific)' },
    ]);
  });

  test('cron mode: step syntax ("*/15")', () => {
    const from = new Date('2026-07-20T10:05:00.000Z');
    const fires = computeNextFires({ cron: '*/15 * * * *', timeZone: 'UTC' }, 3, from);

    expect(fires.map((fire) => fire.id)).toEqual([
      '2026-07-20T10:15:00.000Z',
      '2026-07-20T10:30:00.000Z',
      '2026-07-20T10:45:00.000Z',
    ]);
  });

  test('cron mode: day-of-week names and a range (MON-FRI) skip the weekend', () => {
    // 2026-07-17 is a Friday.
    const from = new Date('2026-07-17T00:00:00.000Z');
    const fires = computeNextFires({ cron: '0 9 * * MON-FRI', timeZone: 'UTC' }, 5, from);

    expect(fires.map((fire) => fire.id)).toEqual([
      '2026-07-17T09:00:00.000Z', // Fri (later the same day as `from`)
      '2026-07-20T09:00:00.000Z', // Mon — 07-18/07-19 (Sat/Sun) skipped
      '2026-07-21T09:00:00.000Z',
      '2026-07-22T09:00:00.000Z',
      '2026-07-23T09:00:00.000Z',
    ]);
  });

  test('cron mode: POSIX OR semantics when both day-of-month and day-of-week are restricted', () => {
    const from = new Date('2026-07-01T00:00:00.000Z');
    const fires = computeNextFires({ cron: '0 0 1,15 * MON', timeZone: 'UTC' }, 5, from);

    // 2026-07-15 is a Wednesday — it fires because day-of-month (1,15) OR
    // day-of-week (MON) matches, not because both do.
    expect(fires.map((fire) => fire.id)).toEqual([
      '2026-07-06T00:00:00.000Z',
      '2026-07-13T00:00:00.000Z',
      '2026-07-15T00:00:00.000Z',
      '2026-07-20T00:00:00.000Z',
      '2026-07-27T00:00:00.000Z',
    ]);
  });

  test('cron mode: an out-of-range field throws', () => {
    expect(() =>
      computeNextFires({ cron: '99 * * * *', timeZone: 'UTC' }, 1, new Date()),
    ).toThrow();
  });

  test('cron mode: an unresolvable alias throws', () => {
    expect(() =>
      computeNextFires({ cron: '0 9 * * XYZ', timeZone: 'UTC' }, 1, new Date()),
    ).toThrow();
  });

  describe('agrees with the scheduler', () => {
    /** The scheduler's own walk: `getNextCronOccurrence` iterated from `from`. */
    function schedulerInstants(
      expression: string,
      timeZone: string,
      from: string,
      count: number,
    ): string[] {
      const instants: string[] = [];
      let cursor = Date.parse(from);
      for (let index = 0; index < count; index += 1) {
        cursor = getNextCronOccurrence(expression, cursor, { timeZone });
        instants.push(new Date(cursor).toISOString());
      }
      return instants;
    }

    const cases = [
      { cron: '0 9 * * 1-5', timeZone: 'UTC', from: '2026-07-20T00:00:00.000Z' },
      { cron: '*/20 * * * *', timeZone: 'UTC', from: '2026-07-20T10:07:00.000Z' },
      { cron: '0 9 * * 1-5', timeZone: 'America/New_York', from: '2026-11-02T00:00:00.000Z' },
      { cron: '30 2 * * *', timeZone: 'America/New_York', from: '2026-03-06T12:00:00.000Z' },
      { cron: '30 1 * * *', timeZone: 'America/Los_Angeles', from: '2026-10-30T12:00:00.000Z' },
    ];

    for (const { cron, timeZone, from } of cases) {
      test(`${cron} in ${timeZone} from ${from}: the preview's ordered instants are the scheduler's`, () => {
        const fires = computeNextFires({ cron, timeZone }, 6, new Date(from));
        expect(fires.map((fire) => fire.id)).toEqual(schedulerInstants(cron, timeZone, from, 6));
      });
    }

    test('a time inside the spring gap is skipped, not shifted: March 9 at 02:30, not March 8 at 03:30', () => {
      const fires = computeNextFires(
        { cron: '30 2 * * *', timeZone: 'America/New_York' },
        2,
        new Date('2026-03-07T12:00:00.000Z'),
      );
      expect(fires.map((fire) => fire.id)).toEqual([
        '2026-03-09T06:30:00.000Z',
        '2026-03-10T06:30:00.000Z',
      ]);
    });

    test('the repeated hour of the fall-back day fires once', () => {
      const fires = computeNextFires(
        { cron: '30 1 * * *', timeZone: 'America/Los_Angeles' },
        3,
        new Date('2026-10-31T12:00:00.000Z'),
      );
      expect(fires.map((fire) => fire.id)).toEqual([
        '2026-11-01T08:30:00.000Z',
        '2026-11-02T09:30:00.000Z',
        '2026-11-03T09:30:00.000Z',
      ]);
    });
  });

  test('cron mode: too many fields throws', () => {
    expect(() =>
      computeNextFires({ cron: '* * * * * * *', timeZone: 'UTC' }, 1, new Date()),
    ).toThrow();
  });

  test('count 0 returns an empty list for both modes', () => {
    const from = new Date('2026-07-20T00:00:00.000Z');
    expect(
      computeNextFires({ every: { unit: 'minutes', count: 5 }, timeZone: 'UTC' }, 0, from),
    ).toEqual([]);
    expect(computeNextFires({ cron: '0 9 * * *', timeZone: 'UTC' }, 0, from)).toEqual([]);
  });

  test('`from` defaults to the current time when omitted', () => {
    const before = Date.now();
    const [fire] = computeNextFires({ every: { unit: 'minutes', count: 1 }, timeZone: 'UTC' }, 1);
    const after = Date.now();

    expect(fire).toBeDefined();
    const fireTime = Date.parse(fire!.id);
    expect(fireTime).toBeGreaterThan(before);
    expect(fireTime).toBeLessThanOrEqual(after + 60_000);
  });
});
