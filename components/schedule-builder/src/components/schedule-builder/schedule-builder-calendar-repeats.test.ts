/// <reference lib="dom" />
// The suite runs under TZ=UTC, so every zone here differs from the host's.
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

import type { ScheduleRepeats, ScheduleValue } from './schedule-builder.types.ts';
import {
  describeSchedule,
  describeScheduleFields,
  draftFromValue,
  valueFromDraft,
} from './schedule-builder.utilities.ts';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: ScheduleBuilder } = await import('./schedule-builder.svelte');

const timeZone = 'America/Los_Angeles';
const ALL_BUT_NEW: readonly ScheduleRepeats[] = [
  'daily',
  'weekdays',
  'weekends',
  'custom-days',
  'monthly',
  'interval',
  'cron',
];

const everyThreeDays: ScheduleValue = {
  calendarInterval: { unit: 'days', count: 3, startDate: '2026-11-09' },
  timeZone,
};
const afterNinetyDays: ScheduleValue = { afterCompletion: { unit: 'days', count: 90 }, timeZone };

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  setSystemTime();
});

function repeatsChoices(container: Element): string[] {
  return [...container.querySelectorAll<HTMLOptionElement>('select[id$="-repeats"] option')].map(
    (option) => option.value,
  );
}

describe('calendar repeats as values', () => {
  test.each([
    everyThreeDays,
    { calendarInterval: { unit: 'weeks', count: 1, startDate: '2026-12-31' }, timeZone },
    afterNinetyDays,
    { afterCompletion: { unit: 'weeks', count: 2 }, timeZone },
  ] satisfies ScheduleValue[])('round-trips %p', (value) => {
    expect(valueFromDraft(draftFromValue(value), value.timeZone)).toEqual(value);
  });

  test('reads back as a sentence, in the singular and the plural', () => {
    const interval = (unit: 'days' | 'weeks', count: number) =>
      describeSchedule({ calendarInterval: { unit, count, startDate: '2026-11-09' }, timeZone });
    expect(interval('days', 1)).toBe('Every day from November 9, 2026');
    expect(interval('days', 3)).toBe('Every 3 days from November 9, 2026');
    expect(interval('weeks', 1)).toBe('Every week from November 9, 2026');
    expect(interval('weeks', 2)).toBe('Every 2 weeks from November 9, 2026');
    const after = (unit: 'days' | 'weeks', count: number) =>
      describeSchedule({ afterCompletion: { unit, count }, timeZone });
    expect(after('days', 1)).toBe('1 day after completion');
    expect(after('days', 90)).toBe('90 days after completion');
    expect(after('weeks', 1)).toBe('1 week after completion');
    expect(after('weeks', 2)).toBe('2 weeks after completion');
  });

  test('reads back as the fields that ask for it', () => {
    expect(describeScheduleFields(everyThreeDays)).toEqual([
      { label: 'Repeats', value: 'Every few days or weeks' },
      { label: 'Every', value: '3 days' },
      { label: 'Starting', value: 'November 9, 2026' },
      { label: 'Time zone', value: 'Pacific time' },
    ]);
    expect(describeScheduleFields(afterNinetyDays)).toEqual([
      { label: 'Repeats', value: 'After completion' },
      { label: 'After completion', value: '90 days' },
      { label: 'Time zone', value: 'Pacific time' },
    ]);
  });
});

describe('ScheduleBuilder repeats options', () => {
  test('offers exactly the settled choices unless a caller asks for more', () => {
    const { container } = render(ScheduleBuilder, { props: {} });
    expect(repeatsChoices(container)).toEqual([...ALL_BUT_NEW]);
  });

  test('offers the caller’s choices in order, and always the value’s own', () => {
    const { container } = render(ScheduleBuilder, {
      props: {
        value: { cron: '0 9 * * *', timeZone },
        repeatsOptions: ['calendar-interval', 'after-completion'],
      },
    });
    expect(repeatsChoices(container)).toEqual(['calendar-interval', 'after-completion', 'daily']);
  });

  test('starts a calendar interval on today’s date in the schedule’s zone', async () => {
    // 21:30 on November 9 in Los Angeles, already November 10 in UTC.
    setSystemTime(new Date('2026-11-10T05:30:00Z'));
    const values: ScheduleValue[] = [];
    const { getByLabelText } = render(ScheduleBuilder, {
      props: {
        value: { cron: '0 9 * * *', timeZone },
        repeatsOptions: ['daily', 'calendar-interval'],
        onValueChange: (value: ScheduleValue) => values.push(value),
      },
    });
    await fireEvent.change(getByLabelText('Repeats'), { target: { value: 'calendar-interval' } });
    expect(values).toEqual([
      { calendarInterval: { unit: 'days', count: 1, startDate: '2026-11-09' }, timeZone },
    ]);
  });

  test('edits the count, the unit and the start date', async () => {
    const values: ScheduleValue[] = [];
    const { getByLabelText } = render(ScheduleBuilder, {
      props: {
        value: everyThreeDays,
        repeatsOptions: ['calendar-interval'],
        onValueChange: (value: ScheduleValue) => values.push(value),
      },
    });
    await fireEvent.change(getByLabelText('Unit'), { target: { value: 'weeks' } });
    expect(values.at(-1)).toEqual({
      calendarInterval: { unit: 'weeks', count: 3, startDate: '2026-11-09' },
      timeZone,
    });
    const start = getByLabelText('Starting');
    await fireEvent.input(start, { target: { value: '2026-12-01' } });
    await fireEvent.change(start, { target: { value: '2026-12-01' } });
    await fireEvent.blur(start);
    expect(values.at(-1)).toEqual({
      calendarInterval: { unit: 'weeks', count: 3, startDate: '2026-12-01' },
      timeZone,
    });
  });

  test('says so, and emits nothing, while the start date is not a date', async () => {
    const values: ScheduleValue[] = [];
    let previews = 0;
    const { container, getByLabelText } = render(ScheduleBuilder, {
      props: {
        value: {
          calendarInterval: { unit: 'days', count: 3, startDate: '2026-02-30' },
          timeZone,
        },
        repeatsOptions: ['calendar-interval'],
        computeNextFires: () => {
          previews += 1;
          return [];
        },
        onValueChange: (value: ScheduleValue) => values.push(value),
      },
    });
    expect(container.textContent).toContain('Enter a real date, such as 2026-11-09.');
    expect(container.textContent).toContain('No preview until the start date is valid.');
    await fireEvent.change(getByLabelText('Unit'), { target: { value: 'weeks' } });
    expect(values).toEqual([]);
    expect(previews).toBe(0);
  });
});

describe('ScheduleBuilder after completion, alone', () => {
  test('draws the count, its unit and nothing to pick a mode', async () => {
    const values: ScheduleValue[] = [];
    let previews = 0;
    const { container, getByRole, queryByLabelText } = render(ScheduleBuilder, {
      props: {
        value: afterNinetyDays,
        repeatsOptions: ['after-completion'],
        timeZoneVisible: false,
        computeNextFires: () => {
          previews += 1;
          return [];
        },
        onValueChange: (value: ScheduleValue) => values.push(value),
      },
    });
    expect(queryByLabelText('Repeats')).toBeNull();
    expect(queryByLabelText('Time zone')).toBeNull();
    expect(container.textContent).toContain('90 days after completion.');
    // An empty row would still take the gap above the fields.
    for (const row of container.querySelectorAll('.cinder-schedule-builder__field-row')) {
      expect(row.childElementCount).toBeGreaterThan(0);
    }
    // Nothing is due until it is completed, so there are no dates to work out.
    expect(previews).toBe(0);
    const count = getByRole('spinbutton', { name: 'Count' });
    await fireEvent.input(count, { target: { value: '30' } });
    await fireEvent.change(count, { target: { value: '30' } });
    await fireEvent.blur(count);
    expect(values.at(-1)).toEqual({ afterCompletion: { unit: 'days', count: 30 }, timeZone });
  });

  test('one unit is words after the count, inside the words the page gives', async () => {
    const props = {
      value: afterNinetyDays,
      variant: 'compact' as const,
      repeatsOptions: ['after-completion' as const],
      timeZoneVisible: false,
      afterCompletionUnits: ['days' as const],
      afterCompletionText: { before: 'Next one appears', after: 'after I complete this one' },
    };
    const { container, getByRole, queryByLabelText, rerender } = render(ScheduleBuilder, { props });
    const words = () => container.textContent?.replaceAll(/\s+/g, ' ').trim();
    expect(queryByLabelText('Unit')).toBeNull();
    expect(getByRole('spinbutton', { name: 'Days' })).toBeTruthy();
    // The compact row is all there is: no summary sentence and no runs.
    expect(words()).toBe('Next one appears Days days after I complete this one');
    await rerender({ ...props, value: { afterCompletion: { unit: 'days', count: 1 }, timeZone } });
    expect(words()).toBe('Next one appears Days day after I complete this one');
  });

  test('offers the units it is given and always the one the value has', async () => {
    const { getByLabelText } = render(ScheduleBuilder, {
      props: {
        value: { afterCompletion: { unit: 'weeks', count: 2 }, timeZone },
        repeatsOptions: ['after-completion'],
        afterCompletionUnits: ['days'],
      },
    });
    const unit = getByLabelText('Unit') as HTMLSelectElement;
    expect([...unit.options].map((option) => option.value)).toEqual(['days', 'weeks']);
    expect(unit.value).toBe('weeks');
  });

  test('starts from a unit it offers, alone or chosen from another repeat', async () => {
    const values: ScheduleValue[] = [];
    const alone = render(ScheduleBuilder, {
      props: { repeatsOptions: ['after-completion'], afterCompletionUnits: ['weeks'] },
    });
    expect(alone.container.textContent).toContain('1 week after completion.');
    alone.unmount();

    const { getByLabelText } = render(ScheduleBuilder, {
      props: {
        value: everyThreeDays,
        repeatsOptions: ['calendar-interval', 'after-completion'],
        afterCompletionUnits: ['weeks'],
        onValueChange: (value: ScheduleValue) => values.push(value),
      },
    });
    await fireEvent.change(getByLabelText('Repeats'), { target: { value: 'after-completion' } });
    expect(values).toEqual([{ afterCompletion: { unit: 'weeks', count: 3 }, timeZone }]);
  });

  test('without a value, starts from its one choice', async () => {
    const { container } = render(ScheduleBuilder, {
      props: { repeatsOptions: ['after-completion'] },
    });
    expect(container.textContent).toContain('1 day after completion.');
  });

  test('a controlled value of either kind replaces the other', async () => {
    const { container, rerender } = render(ScheduleBuilder, {
      props: { value: afterNinetyDays, repeatsOptions: ['calendar-interval', 'after-completion'] },
    });
    await rerender({ value: everyThreeDays });
    expect(container.textContent).toContain('Every 3 days from November 9, 2026.');
    await rerender({
      value: { calendarInterval: { unit: 'days', count: 3, startDate: '2026-11-10' }, timeZone },
    });
    expect(container.textContent).toContain('Every 3 days from November 10, 2026.');
  });
});
