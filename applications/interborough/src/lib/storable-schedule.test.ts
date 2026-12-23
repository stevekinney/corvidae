import { describe, expect, test } from 'bun:test';

import type { ScheduleValue } from '@lostgradient/cinder';

import { scheduleValueTimeZone, scheduleValueToWireSpec } from '../routes/schedules/cadence.ts';
import { scheduleFieldsOf } from '../routes/workflow-definitions/workflow-schedule-value.ts';
import { computeNextFires } from './format/cron-preview.ts';

const timeZone = 'America/Chicago';

/** Repeats Cinder can describe and neither Weft nor the Bureau can store. */
const REFUSED: readonly (readonly [string, ScheduleValue])[] = [
  [
    'a calendar interval',
    { calendarInterval: { unit: 'days', count: 90, startDate: '2026-11-09' }, timeZone },
  ],
  ['an after-completion repeat', { afterCompletion: { unit: 'days', count: 90 }, timeZone }],
  // Not a value the types allow, but one a stored or hand-written value could hold.
  [
    'an interval in a unit it does not know',
    { every: { unit: 'days', count: 90 }, timeZone } as unknown as ScheduleValue,
  ],
];

describe('a repeat Interborough cannot store', () => {
  test.each(REFUSED)('%s is refused, never rewritten', (_name, value) => {
    expect(() => scheduleFieldsOf(value)).toThrow(RangeError);
    expect(() => scheduleValueToWireSpec(value)).toThrow(RangeError);
    expect(() => scheduleValueTimeZone(value)).toThrow(RangeError);
    expect(() => computeNextFires(value, 1)).toThrow(RangeError);
  });
});
