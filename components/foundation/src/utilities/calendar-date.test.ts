import { describe, expect, test } from 'bun:test';

import {
  addDays,
  addMonths,
  clampDayToMonth,
  createCalendarDate,
  isSupportedCalendarDate,
  parseIsoDate,
  startOfMonth,
  startOfWeek,
  toIsoDate,
} from './calendar-date.ts';

describe('calendar-date', () => {
  test('parseIsoDate accepts real days, including a leap day, and rejects the rest', () => {
    expect(toIsoDate(parseIsoDate('2024-02-29')!)).toBe('2024-02-29');
    expect(parseIsoDate('2023-02-29')).toBeNull();
    expect(parseIsoDate('2026-13-01')).toBeNull();
    expect(parseIsoDate('2026-6-1')).toBeNull();
    expect(parseIsoDate(undefined)).toBeNull();
  });

  test('keeps years below 100 and year zero intact', () => {
    expect(toIsoDate(createCalendarDate(0, 0, 1))).toBe('0000-01-01');
    expect(toIsoDate(parseIsoDate('0099-12-31')!)).toBe('0099-12-31');
    expect(isSupportedCalendarDate(createCalendarDate(0, 0, 1))).toBe(true);
    expect(isSupportedCalendarDate(createCalendarDate(-1, 11, 31))).toBe(false);
    expect(isSupportedCalendarDate(createCalendarDate(10000, 0, 1))).toBe(false);
  });

  test('addDays and addMonths cross month and year edges', () => {
    expect(toIsoDate(addDays(parseIsoDate('2026-12-31')!, 1))).toBe('2027-01-01');
    expect(toIsoDate(addMonths(parseIsoDate('2026-12-15')!, 1))).toBe('2027-01-01');
    expect(toIsoDate(addMonths(parseIsoDate('2026-01-15')!, -1))).toBe('2025-12-01');
    expect(toIsoDate(startOfMonth(parseIsoDate('2026-06-17')!))).toBe('2026-06-01');
  });

  test('startOfWeek honours every first day of the week', () => {
    // 2026-06-17 is a Wednesday.
    const wednesday = parseIsoDate('2026-06-17')!;
    const expected = [
      '2026-06-14',
      '2026-06-15',
      '2026-06-16',
      '2026-06-17',
      '2026-06-11',
      '2026-06-12',
      '2026-06-13',
    ];
    expected.forEach((iso, weekStart) => {
      expect(toIsoDate(startOfWeek(wednesday, weekStart))).toBe(iso);
    });
  });

  test('clampDayToMonth clamps to the last day, leap years included', () => {
    expect(toIsoDate(clampDayToMonth(2026, 1, 31))).toBe('2026-02-28');
    expect(toIsoDate(clampDayToMonth(2024, 1, 31))).toBe('2024-02-29');
    expect(toIsoDate(clampDayToMonth(2026, 5, 15))).toBe('2026-06-15');
  });
});
