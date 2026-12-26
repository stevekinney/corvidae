/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: WeekSchedule } = await import('./week-schedule.svelte');

describe('WeekSchedule', () => {
  test('renders one row per day with its day, range and description', () => {
    const { container } = render(WeekSchedule, {
      days: [
        { day: 'Mon', start: '2:00 pm', end: '8:00 pm', description: 'Half-price wells' },
        { day: 'Tue', start: '4:00 pm', end: '7:00 pm' },
      ],
    });
    const rows = [...container.querySelectorAll('li')];
    expect(rows).toHaveLength(2);
    expect(rows[0]?.querySelector('.cinder-week-schedule__day')?.textContent).toBe('Mon');
    expect(rows[0]?.querySelector('.cinder-week-schedule__times')?.textContent).toBe(
      '2:00 pm – 8:00 pm',
    );
    expect(rows[0]?.querySelector('.cinder-week-schedule__description')?.textContent).toContain(
      'Half-price wells',
    );
  });

  test('a closed day keeps its row and reads Closed instead of a range', () => {
    const { container } = render(WeekSchedule, {
      days: [
        { day: 'Wed', start: '4:00 pm', end: '7:00 pm' },
        { day: 'Thu', closed: true },
      ],
    });
    const rows = [...container.querySelectorAll('li')];
    expect(rows).toHaveLength(2);
    expect(rows[1]?.querySelector('.cinder-week-schedule__times')?.textContent).toBe('Closed');
    expect(rows[1]?.querySelector('time')).toBeNull();
  });

  test('marks only today as the current date', () => {
    const { container } = render(WeekSchedule, {
      days: [
        { day: 'Mon', start: '2:00 pm', end: '8:00 pm' },
        { day: 'Tue', start: '2:00 pm', end: '8:00 pm', today: true },
      ],
    });
    const current = container.querySelectorAll('[aria-current="date"]');
    expect(current).toHaveLength(1);
    expect(current[0]?.textContent).toContain('Tue');
  });

  test('a live window shows an On now pill, and liveLabel replaces the text', () => {
    const { container } = render(WeekSchedule, {
      liveLabel: 'Open',
      days: [{ day: 'Mon', start: '2:00 pm', end: '8:00 pm', live: true }],
    });
    expect(container.querySelector('.cinder-week-schedule__live')?.textContent).toBe('Open');
  });

  test('a window that crosses midnight says next day inside the range', () => {
    const { container } = render(WeekSchedule, {
      days: [{ day: 'Fri', start: '10:00 pm', end: '2:00 am', endsNextDay: true }],
    });
    expect(container.querySelector('.cinder-week-schedule__times')?.textContent).toBe(
      '10:00 pm – 2:00 am next day',
    );
  });

  test('a day holds several windows under one row, label, fill and current date', () => {
    const { container } = render(WeekSchedule, {
      days: [
        {
          day: 'Today',
          today: true,
          windows: [
            { start: '3 pm', end: '6 pm', description: 'Wine', live: true },
            { start: '10 pm', end: '1 am', description: 'Late night', endsNextDay: true },
          ],
        },
      ],
    });
    expect(container.querySelectorAll('li')).toHaveLength(1);
    expect(container.querySelectorAll('[aria-current="date"]')).toHaveLength(1);
    expect(container.querySelectorAll('.cinder-week-schedule__day')).toHaveLength(1);
    const texts = (name: string) =>
      [...container.querySelectorAll(`.cinder-week-schedule__${name}`)].map((element) =>
        element.textContent?.trim(),
      );
    expect(texts('times')).toEqual(['3 pm – 6 pm', '10 pm – 1 am next day']);
    expect(texts('description')).toEqual(['Wine', 'Late night']);
    expect(texts('when')).toEqual(['3 pm – 6 pm On now', '10 pm – 1 am next day']);
  });

  test('rangeLabel sets the words between a start and an end', () => {
    const { container } = render(WeekSchedule, {
      rangeLabel: 'to',
      days: [
        { day: 'Mon', start: '3', end: '6 pm' },
        { day: 'Tue', windows: [{ start: '4', end: '7 pm' }] },
      ],
    });
    expect(
      [...container.querySelectorAll('.cinder-week-schedule__times')].map(
        (element) => element.textContent,
      ),
    ).toEqual(['3 to 6 pm', '4 to 7 pm']);
  });

  test('windows replace a day’s own window, and closed wins over both', () => {
    const { container } = render(WeekSchedule, {
      days: [
        { day: 'Mon', start: '1 pm', end: '2 pm', windows: [{ start: '4 pm', end: '7 pm' }] },
        { day: 'Tue', closed: true, windows: [{ start: '4 pm', end: '7 pm' }] },
      ],
    });
    expect(
      [...container.querySelectorAll('.cinder-week-schedule__times')].map(
        (element) => element.textContent,
      ),
    ).toEqual(['4 pm – 7 pm', 'Closed']);
  });

  test('merges a custom class and names the list', () => {
    const { container } = render(WeekSchedule, { days: [], class: 'extra', label: 'Hours' });
    const list = container.querySelector('ol');
    expect(list?.classList.contains('cinder-week-schedule')).toBe(true);
    expect(list?.classList.contains('extra')).toBe(true);
    expect(list?.getAttribute('aria-label')).toBe('Hours');
  });

  test('stylesheet keeps the range unbroken and the day column at 56px', () => {
    const css = readFileSync(new URL('./week-schedule.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.cinder-week-schedule__times \{[^}]*white-space: nowrap/);
    // The list's first column is 56px and the row's start padding, which a subgrid row takes out.
    expect(css).toMatch(/grid-template-columns:\s*calc\(3\.5rem \+ var\(--cinder-space-3\)\)/);
  });
});
