import { describe, expect, test } from 'bun:test';

import { instantAt, isKnownTimeZone, todayIsoIn, wallClockAt } from './zoned-time.ts';

// The suite runs under TZ=UTC, so each zone here differs from the host's.
const LOS_ANGELES = 'America/Los_Angeles';
const AUCKLAND = 'Pacific/Auckland';

const at = (date: string, time: string, zone?: string) =>
  new Date(instantAt({ date, time }, zone)).toISOString();

describe('wallClockAt', () => {
  test('reads one instant as a different day in each zone', () => {
    const instant = new Date('2026-11-10T05:30:00Z');
    expect(wallClockAt(instant)).toEqual({ date: '2026-11-10', time: '05:30:00' });
    expect(wallClockAt(instant, LOS_ANGELES)).toEqual({ date: '2026-11-09', time: '21:30:00' });
    expect(wallClockAt(instant, AUCKLAND)).toEqual({ date: '2026-11-10', time: '18:30:00' });
  });

  test('writes midnight as 00, never 24', () => {
    expect(wallClockAt(new Date('2026-11-09T08:00:00Z'), LOS_ANGELES).time).toBe('00:00:00');
  });

  test('todayIsoIn is the zone’s own day', () => {
    const now = new Date('2026-11-09T11:30:00Z');
    expect(todayIsoIn(LOS_ANGELES, now)).toBe('2026-11-09');
    expect(todayIsoIn(AUCKLAND, now)).toBe('2026-11-10');
  });
});

describe('instantAt', () => {
  test('follows the offset in force on each side of a change', () => {
    expect(at('2026-10-31', '09:00:00', LOS_ANGELES)).toBe('2026-10-31T16:00:00.000Z');
    expect(at('2026-11-02', '09:00:00', LOS_ANGELES)).toBe('2026-11-02T17:00:00.000Z');
    expect(at('2026-09-26', '09:00:00', AUCKLAND)).toBe('2026-09-25T21:00:00.000Z');
    expect(at('2026-09-28', '09:00:00', AUCKLAND)).toBe('2026-09-27T20:00:00.000Z');
  });

  test('takes the first of a repeated time, and moves a skipped time forward', () => {
    expect(at('2026-11-01', '01:30:00', LOS_ANGELES)).toBe('2026-11-01T08:30:00.000Z');
    expect(at('2026-03-08', '02:30:00', LOS_ANGELES)).toBe('2026-03-08T10:30:00.000Z');
  });

  test('is right on the day of a change, after it', () => {
    expect(at('2026-03-08', '09:00:00', LOS_ANGELES)).toBe('2026-03-08T16:00:00.000Z');
    expect(at('2026-11-01', '09:00:00', LOS_ANGELES)).toBe('2026-11-01T17:00:00.000Z');
    expect(at('2026-09-27', '09:00:00', AUCKLAND)).toBe('2026-09-26T20:00:00.000Z');
  });

  test('uses the host’s zone without one', () => {
    expect(at('2026-11-09', '14:00:00')).toBe('2026-11-09T14:00:00.000Z');
  });
});

test('isKnownTimeZone refuses a name the runtime does not know', () => {
  expect(isKnownTimeZone(AUCKLAND)).toBe(true);
  expect(isKnownTimeZone('Mars/Olympus_Mons')).toBe(false);
});
