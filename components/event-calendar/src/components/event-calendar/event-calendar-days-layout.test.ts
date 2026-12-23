/// <reference lib="dom" />
// The suite runs under TZ=UTC, so every zone here differs from the host's.
import { afterEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';
import { createRawSnippet } from 'svelte';

import type { EventCalendarEvent, EventCalendarToolbar } from './event-calendar.types.ts';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: EventCalendar } = await import('./event-calendar.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  setSystemTime();
});

const events: EventCalendarEvent[] = [
  { id: 'due', title: 'Submit the application', start: '2026-11-09', kind: 'Due', marked: true },
  {
    id: 'dentist',
    title: 'Dentist',
    start: '2026-11-09T14:00:00',
    end: '2026-11-09T15:00:00',
    kind: 'Appointment',
  },
  { id: 'recycling', title: 'Recycling pickup', start: '2026-11-09', href: '/items/recycling' },
];

const base = {
  layout: 'days' as const,
  startDate: '2026-11-09',
  today: '2026-11-09',
  timeZone: 'America/Los_Angeles',
  events,
};

/** Text with every kind of space as one plain space, since `Intl` puts thin ones round a dash. */
const plain = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();

function dayOf(container: Element, date: string): HTMLElement {
  const day = container.querySelector<HTMLElement>(`[data-day-date="${date}"]`);
  if (!day) throw new Error(`No day ${date}`);
  return day;
}

const entriesOf = (day: Element) =>
  [...day.querySelectorAll('[data-event-control]')].map((entry) => plain(entry.textContent));

const datesOf = (container: Element) =>
  [...container.querySelectorAll<HTMLElement>('[data-day-date]')].map(
    (day) => day.dataset['dayDate'],
  );

describe('EventCalendar days layout', () => {
  test('draws the asked number of days from the start date, and no month grid', () => {
    const { container, queryByRole } = render(EventCalendar, { props: { ...base, dayCount: 3 } });
    expect(datesOf(container)).toEqual(['2026-11-09', '2026-11-10', '2026-11-11']);
    expect(queryByRole('grid')).toBeNull();
  });

  test('names each day as a region with a heading, and marks today', () => {
    const { container, getAllByRole, getByRole } = render(EventCalendar, { props: base });
    expect(getAllByRole('region')).toHaveLength(7);
    const today = getByRole('region', { name: 'Mon, Nov 9, today' });
    expect(today.querySelector('h3')?.textContent).toContain('Mon, Nov 9');
    expect(container.querySelectorAll('[aria-current="date"]')).toHaveLength(1);
    expect(getByRole('region', { name: 'Tue, Nov 10' })).toBeTruthy();
  });

  test('takes the caller’s words for a day', () => {
    const { getByRole } = render(EventCalendar, {
      props: {
        ...base,
        dayLabel: ({ date, today }: { date: string; today: boolean }) =>
          `Day ${Number(date.slice(8))}${today ? ', today' : ''}`,
      },
    });
    expect(getByRole('region', { name: 'Day 9, today' })).toBeTruthy();
  });

  test('stacks all-day, then timed, then marked, each named by kind, title and time', () => {
    const { container } = render(EventCalendar, { props: base });
    const day = dayOf(container, '2026-11-09');
    expect(entriesOf(day)).toEqual([
      'All day Recycling pickup',
      'Appointment 2:00 – 3:00 PM Dentist',
      'Due Submit the application',
    ]);
    expect(
      [...day.querySelectorAll<HTMLElement>('[data-look]')].map((entry) => entry.dataset['look']),
    ).toEqual(['all-day', 'timed', 'marked']);
  });

  test('timeLabel words a timed entry, given its instants and no end when it has none', () => {
    const { container } = render(EventCalendar, {
      props: {
        ...base,
        events: [
          { id: 'a', title: 'Dentist', start: '2026-11-09T22:00:00Z', end: '2026-11-09T23:00:00Z' },
          { id: 'b', title: 'Call', start: '2026-11-09T23:30:00Z' },
          { id: 'c', title: 'Recycling', start: '2026-11-09' },
        ],
        timeLabel: (event: EventCalendarEvent, time: { start: Date; end?: Date }) =>
          `${event.id} ${time.start.toISOString()} ${'end' in time ? time.end.toISOString() : 'open'}`,
      },
    });
    expect(entriesOf(dayOf(container, '2026-11-09'))).toEqual([
      'All day Recycling',
      'a 2026-11-09T22:00:00.000Z 2026-11-09T23:00:00.000Z Dentist',
      'b 2026-11-09T23:30:00.000Z open Call',
    ]);
  });

  test('an entry is a link or a button, and either reports the event', async () => {
    const chosen: string[] = [];
    const { getByRole } = render(EventCalendar, {
      props: { ...base, onEventSelect: (event: EventCalendarEvent) => chosen.push(event.id) },
    });
    const link = getByRole('link', { name: /Recycling pickup/ });
    expect(link.getAttribute('href')).toBe('/items/recycling');
    const button = getByRole('button', { name: /Dentist/ });
    expect(button.tabIndex).toBe(0);
    await fireEvent.click(button);
    expect(chosen).toEqual(['dentist']);
  });

  test('moves by the number of days shown, and back to today', async () => {
    const starts: string[] = [];
    const { container, getByRole } = render(EventCalendar, {
      props: { ...base, dayCount: 3, onStartDateChange: (date: string) => starts.push(date) },
    });
    await fireEvent.click(getByRole('button', { name: 'Next days' }));
    expect(datesOf(container)).toEqual(['2026-11-12', '2026-11-13', '2026-11-14']);
    await fireEvent.click(getByRole('button', { name: 'Previous days' }));
    await fireEvent.click(getByRole('button', { name: 'Previous days' }));
    expect(starts).toEqual(['2026-11-12', '2026-11-09', '2026-11-06']);
    await fireEvent.click(getByRole('button', { name: 'Today' }));
    expect(starts.at(-1)).toBe('2026-11-09');
  });

  test('a week with no start date opens on the first day of today’s week', () => {
    const { container } = render(EventCalendar, {
      props: { ...base, startDate: undefined, today: '2026-11-11', firstDayOfWeek: 1 },
    });
    expect(datesOf(container)[0]).toBe('2026-11-09');
  });

  test('without its toolbar, a day heading takes the heading level and no name dangles', () => {
    const { container, queryByRole, getByRole } = render(EventCalendar, {
      props: { ...base, toolbarVisible: false, headingLevel: 2, label: 'Week' },
    });
    expect(queryByRole('button', { name: 'Next days' })).toBeNull();
    expect(container.querySelectorAll('h2')).toHaveLength(7);
    expect(getByRole('group', { name: 'Week' })).toBeTruthy();
    for (const element of container.querySelectorAll('[aria-labelledby]')) {
      expect(document.getElementById(element.getAttribute('aria-labelledby') ?? '')).not.toBeNull();
    }
  });

  test('gives a caller’s toolbar the label and the three moves', async () => {
    let given: EventCalendarToolbar | undefined;
    const toolbar = createRawSnippet<[EventCalendarToolbar]>((read) => ({
      render: () => {
        given = read();
        return '<p>Mine</p>';
      },
    }));
    const starts: string[] = [];
    const { container, queryByRole } = render(EventCalendar, {
      props: {
        ...base,
        firstDayOfWeek: 1,
        toolbar,
        onStartDateChange: (date: string) => starts.push(date),
      },
    });
    expect(container.textContent).toContain('Mine');
    expect(queryByRole('button', { name: 'Next days' })).toBeNull();
    expect(plain(given?.label)).toBe('Nov 9 – 15, 2026');
    given?.next();
    given?.today();
    given?.previous();
    expect(starts).toEqual(['2026-11-16', '2026-11-09', '2026-11-02']);
  });

  test('marks empty days so the narrow list can leave them out', () => {
    const { container } = render(EventCalendar, { props: { ...base, emptyDaysVisible: false } });
    const root = container.querySelector('.cinder-event-calendar');
    expect(root?.querySelector('[data-empty-days="hidden"]')).not.toBeNull();
    expect(dayOf(container, '2026-11-10').hasAttribute('data-empty')).toBe(true);
    expect(dayOf(container, '2026-11-09').hasAttribute('data-empty')).toBe(false);
  });

  test('an entry over midnight shows its start and end on both days', () => {
    const { container } = render(EventCalendar, {
      props: {
        ...base,
        events: [
          { id: 'n', title: 'Train', start: '2026-11-09T23:00:00', end: '2026-11-10T01:00:00' },
        ],
      },
    });
    expect(entriesOf(dayOf(container, '2026-11-09'))).toEqual([
      '11:00 PM – 1:00 AM Train (continues to next day)',
    ]);
    expect(entriesOf(dayOf(container, '2026-11-10'))).toEqual([
      '11:00 PM – 1:00 AM Train (continues from previous day)',
    ]);
  });
});

describe('EventCalendar time zone', () => {
  // 06:30 UTC on November 10 is still the evening of the 9th in Los Angeles.
  const instant: EventCalendarEvent = {
    id: 'call',
    title: 'Call',
    start: '2026-11-10T06:30:00Z',
    end: '2026-11-10T07:00:00Z',
  };

  test.each([
    ['America/Los_Angeles', '2026-11-09', '10:30 – 11:00 PM Call'],
    ['Pacific/Auckland', '2026-11-10', '7:30 – 8:00 PM Call'],
  ])('an instant lands on its day and time in %s', (timeZone, date, text) => {
    const { container } = render(EventCalendar, {
      props: { ...base, timeZone, events: [instant] },
    });
    expect(entriesOf(dayOf(container, date))).toEqual([text]);
  });

  test.each(['America/Los_Angeles', 'Pacific/Auckland'])(
    'a bare date and a time without a zone stay where they are in %s',
    (timeZone) => {
      const { container } = render(EventCalendar, { props: { ...base, timeZone } });
      expect(entriesOf(dayOf(container, '2026-11-09'))).toHaveLength(3);
      expect(plain(dayOf(container, '2026-11-09').textContent)).toContain('2:00 – 3:00 PM');
    },
  );

  test('the hour that happens twice keeps its real order', () => {
    // Clocks go back at 2:00 AM on November 1 in Los Angeles.
    const { container } = render(EventCalendar, {
      props: {
        ...base,
        startDate: '2026-11-01',
        events: [
          { id: 'second', title: 'Second', start: '2026-11-01T09:15:00Z' },
          { id: 'first', title: 'First', start: '2026-11-01T08:45:00Z' },
        ],
      },
    });
    expect(entriesOf(dayOf(container, '2026-11-01'))).toEqual(['1:45 AM First', '1:15 AM Second']);
  });

  test('a day of 23 hours still ends at its own midnight', () => {
    // Clocks go forward on September 27, 2026 in Auckland, so midnight is 11:00 UTC that day.
    const { container } = render(EventCalendar, {
      props: {
        ...base,
        timeZone: 'Pacific/Auckland',
        startDate: '2026-09-27',
        events: [
          { id: 'day', title: 'Day', start: '2026-09-26T20:00:00Z', end: '2026-09-27T11:00:00Z' },
        ],
      },
    });
    expect(entriesOf(dayOf(container, '2026-09-27'))).toEqual(['9:00 AM – 12:00 AM Day']);
    expect(entriesOf(dayOf(container, '2026-09-28'))).toEqual([]);
  });

  test('today is today in the zone, not in the browser’s', () => {
    setSystemTime(new Date('2026-11-10T05:30:00Z'));
    const { container } = render(EventCalendar, { props: { ...base, today: undefined } });
    expect(
      container.querySelector('[aria-current="date"]')?.closest<HTMLElement>('[data-day-date]')
        ?.dataset['dayDate'],
    ).toBe('2026-11-09');
  });

  test('the month grid reads the zone too', () => {
    const { container } = render(EventCalendar, {
      props: {
        events: [instant],
        month: '2026-11',
        layout: 'grid',
        timeZone: 'America/Los_Angeles',
      },
    });
    const cell = container.querySelector('[data-cell-iso="2026-11-09"]');
    expect(plain(cell?.querySelector('[data-event-control]')?.textContent)).toBe('10:30 PM Call');
  });

  test('a zone the runtime does not know falls back to the browser’s and warns the developer', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { container } = render(EventCalendar, {
        props: { ...base, timeZone: 'Mars/Olympus', events: [instant] },
      });
      expect(entriesOf(dayOf(container, '2026-11-10'))).toEqual(['6:30 – 7:00 AM Call']);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
