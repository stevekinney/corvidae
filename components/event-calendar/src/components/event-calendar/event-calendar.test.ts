/// <reference lib="dom" />
// The suite runs under TZ=UTC (the package `test` script). Container queries are not evaluated by
// happy-dom, so the narrow-container switch from grid to agenda at 40rem is verified only
// visually, through the `agenda` example in a 22rem container. The agenda markup is tested here
// by forcing it with `layout="agenda"`.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render, fireEvent, cleanup, waitFor } = await import('@testing-library/svelte');
const { tick } = await import('svelte');
const { default: EventCalendar } = await import('./event-calendar.svelte');
const { default: BindingHarness } = await import('./event-calendar-binding.fixture.svelte');

type CalendarEvent = import('./event-calendar.types.ts').EventCalendarEvent;

const TODAY = '2026-06-17';

beforeEach(() => document.body.replaceChildren());
afterEach(() => cleanup());

/** Advances Svelte's scheduler until `predicate` holds, counted in turns rather than time. */
async function settle(predicate: () => boolean, turns = 50): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) {
    if (predicate()) return;
    await tick();
  }
  await tick();
}

function cellFor(container: Element, iso: string): HTMLElement {
  const cell = container.querySelector<HTMLElement>(`[data-cell-iso="${iso}"]`);
  if (!cell) throw new Error(`no cell for ${iso}`);
  return cell;
}

function chipTitles(container: Element, iso: string): string[] {
  return [...cellFor(container, iso).querySelectorAll('.cinder-event-calendar__title')].map(
    (node) => node.textContent ?? '',
  );
}

function dayButton(container: Element, iso: string): HTMLButtonElement {
  return cellFor(container, iso).querySelector<HTMLButtonElement>('[data-day]')!;
}

function focusedDay(container: Element): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[data-day][tabindex="0"]')];
}

function key(target: Element, name: string, init: KeyboardEventInit = {}) {
  return fireEvent.keyDown(target, { key: name, ...init });
}

function eventNamed(id: string, start: string, rest: Partial<CalendarEvent> = {}): CalendarEvent {
  return { id, title: `Event ${id}`, start, ...rest };
}

function renderCalendar(props: Record<string, unknown> = {}) {
  // `events` is also a Svelte mount option, so every prop travels under `props`.
  return render(EventCalendar, {
    props: { month: '2026-06', today: TODAY, events: [], ...props },
  });
}

describe('EventCalendar placement', () => {
  test('puts an all-day event in exactly its own cell', () => {
    const { container } = renderCalendar({ events: [eventNamed('a', '2026-06-10')] });
    expect(chipTitles(container, '2026-06-10')).toEqual(['Event a']);
    expect(container.querySelectorAll('[role="grid"] .cinder-event-calendar__event')).toHaveLength(
      1,
    );
    expect(dayButton(container, '2026-06-10').id.endsWith('day-2026-06-10')).toBe(true);
  });

  test('a multi-day all-day event covers every day, marked as continuing', () => {
    const { container } = renderCalendar({
      events: [eventNamed('conf', '2026-06-09', { end: '2026-06-11' })],
    });
    const chips = ['09', '10', '11'].map((day) =>
      cellFor(container, `2026-06-${day}`).querySelector('.cinder-event-calendar__event')!,
    );
    expect(chips[0]!.hasAttribute('data-continues-before')).toBe(false);
    expect(chips[0]!.hasAttribute('data-continues-after')).toBe(true);
    expect(chips[1]!.hasAttribute('data-continues-before')).toBe(true);
    expect(chips[1]!.hasAttribute('data-continues-after')).toBe(true);
    expect(chips[2]!.hasAttribute('data-continues-before')).toBe(true);
    expect(chips[2]!.hasAttribute('data-continues-after')).toBe(false);
    expect(chipTitles(container, '2026-06-12')).toEqual([]);
    expect(chips[1]!.textContent).toContain('continues from previous day');
    expect(chips[1]!.textContent).toContain('continues to next day');
  });

  test('a timed event across midnight appears on both days', () => {
    const { container } = renderCalendar({
      events: [eventNamed('late', '2026-06-12T22:00:00', { end: '2026-06-13T01:00:00' })],
    });
    expect(chipTitles(container, '2026-06-12')).toEqual(['Event late']);
    expect(chipTitles(container, '2026-06-13')).toEqual(['Event late']);
    expect(chipTitles(container, '2026-06-14')).toEqual([]);
  });

  test('a timed end at exactly midnight does not claim that day', () => {
    const { container } = renderCalendar({
      events: [eventNamed('night', '2026-06-12T20:00:00', { end: '2026-06-13T00:00:00' })],
    });
    expect(chipTitles(container, '2026-06-12')).toEqual(['Event night']);
    expect(chipTitles(container, '2026-06-13')).toEqual([]);
  });

  test('an event crossing a month edge fills the leading and trailing outside cells', () => {
    const { container } = renderCalendar({
      events: [
        eventNamed('edge', '2026-05-31', { end: '2026-06-02' }),
        eventNamed('next', '2026-07-01'),
      ],
    });
    expect(chipTitles(container, '2026-05-31')).toEqual(['Event edge']);
    expect(chipTitles(container, '2026-06-01')).toEqual(['Event edge']);
    expect(chipTitles(container, '2026-06-02')).toEqual(['Event edge']);
    expect(cellFor(container, '2026-05-31').hasAttribute('data-outside')).toBe(true);
    expect(chipTitles(container, '2026-07-01')).toEqual(['Event next']);
    expect(cellFor(container, '2026-07-01').hasAttribute('data-outside')).toBe(true);
  });

  test('skips events outside the grid, unparsable, or ending before they start', () => {
    const { container } = renderCalendar({
      events: [
        eventNamed('far', '2027-01-01'),
        eventNamed('bad', 'not a date'),
        eventNamed('backwards', '2026-06-10', { end: '2026-06-08' }),
        eventNamed('backwards-timed', '2026-06-10T10:00:00', { end: '2026-06-10T09:00:00' }),
      ],
    });
    expect(container.querySelectorAll('.cinder-event-calendar__event')).toHaveLength(0);
  });

  test('absolute instants land on the local day', () => {
    const { container } = renderCalendar({
      events: [eventNamed('utc', '2026-06-15T23:30:00Z')],
    });
    expect(chipTitles(container, '2026-06-15')).toEqual(['Event utc']);
  });

  test('orders all-day before timed, then by time', () => {
    const { container } = renderCalendar({
      events: [
        eventNamed('late', '2026-06-10T15:00:00'),
        eventNamed('early', '2026-06-10T09:00:00'),
        eventNamed('all', '2026-06-10'),
      ],
    });
    expect(chipTitles(container, '2026-06-10')).toEqual(['Event all', 'Event early', 'Event late']);
  });

  test('firstDayOfWeek starts the grid on that weekday', () => {
    const { container } = renderCalendar({ firstDayOfWeek: 1 });
    const names = [...container.querySelectorAll('[role="columnheader"] .cinder-sr-only')].map(
      (node) => node.textContent,
    );
    expect(names[0]).toBe('Monday');
    expect(names[6]).toBe('Sunday');
    const first = container.querySelector('[role="grid"] [data-cell-iso]') as HTMLElement;
    expect(first.dataset['cellIso']).toBe('2026-06-01');
  });

  test('locale formats the heading', () => {
    const { container } = renderCalendar({ locale: 'de-DE' });
    expect(container.querySelector('h2')?.textContent?.trim()).toBe('Juni 2026');
  });
});

describe('EventCalendar overflow', () => {
  const crowded = ['a', 'b', 'c', 'd', 'e'].map((id) => eventNamed(id, '2026-06-18'));

  test('shows the limit then a +N more button', () => {
    const { container } = renderCalendar({ events: crowded });
    const cell = cellFor(container, '2026-06-18');
    expect(cell.querySelectorAll('.cinder-event-calendar__event')).toHaveLength(3);
    expect(cell.querySelectorAll('.cinder-event-calendar__more button')).toHaveLength(1);
    expect(cell.querySelector('.cinder-event-calendar__more button')?.textContent?.trim()).toBe(
      '+2 more',
    );
  });

  test('maxEventsPerDay recomputes and a day within the limit has no more button', () => {
    const { container } = renderCalendar({
      events: [...crowded, eventNamed('x', '2026-06-19'), eventNamed('y', '2026-06-19')],
      maxEventsPerDay: 2,
    });
    expect(
      cellFor(container, '2026-06-18')
        .querySelector('.cinder-event-calendar__more button')
        ?.textContent?.trim(),
    ).toBe('+3 more');
    expect(
      cellFor(container, '2026-06-19').querySelector('.cinder-event-calendar__more'),
    ).toBeNull();
  });

  test('the button opens a dialog listing every event, and Escape returns focus to it', async () => {
    const { container } = renderCalendar({ events: crowded });
    const more = cellFor(container, '2026-06-18').querySelector<HTMLButtonElement>(
      '.cinder-event-calendar__more button',
    )!;
    more.focus();
    await fireEvent.click(more);
    await settle(() => document.querySelector('[role="dialog"]') !== null);
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    const titles = [...dialog.querySelectorAll('.cinder-event-calendar__title')].map(
      (node) => node.textContent,
    );
    expect(titles).toEqual(['Event a', 'Event b', 'Event c', 'Event d', 'Event e']);
    expect(dialog.querySelector('h3')?.textContent?.trim()).toBe('Thursday, June 18');

    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle(() => document.querySelector('[role="dialog"]') === null);
    await settle(() => document.activeElement === more);
    expect(document.activeElement).toBe(more);
  });
});

describe('EventCalendar chips', () => {
  test('timed events show a formatted time, all-day events do not', () => {
    const { container } = renderCalendar({
      events: [eventNamed('t', '2026-06-10T14:30:00'), eventNamed('d', '2026-06-11')],
    });
    const time = cellFor(container, '2026-06-10').querySelector('time')!;
    expect(time.textContent?.replace(/\s/g, ' ')).toBe('2:30 PM');
    expect(time.getAttribute('datetime')).toBe('2026-06-10T14:30:00');
    expect(cellFor(container, '2026-06-11').querySelector('time')).toBeNull();
  });

  test('tone defaults to neutral and every tone has its own dot shape', () => {
    const tones = ['accent', 'neutral', 'success', 'warning', 'danger'] as const;
    const { container } = renderCalendar({
      events: [
        ...tones.map((tone) => eventNamed(tone, '2026-06-10', { tone })),
        eventNamed('plain', '2026-06-11'),
      ],
      maxEventsPerDay: 9,
    });
    const shapes = [
      ...cellFor(container, '2026-06-10').querySelectorAll('.cinder-event-calendar__event'),
    ].map((chip) => [
      chip.getAttribute('data-tone'),
      chip.querySelector('.cinder-event-calendar__dot')?.getAttribute('data-shape'),
    ]);
    expect(new Set(shapes.map(([, shape]) => shape)).size).toBe(5);
    expect(new Set(shapes.map(([tone]) => tone))).toEqual(new Set(tones));
    expect(
      cellFor(container, '2026-06-11')
        .querySelector('.cinder-event-calendar__event')
        ?.getAttribute('data-tone'),
    ).toBe('neutral');
  });

  test('renders a link for an href and a button otherwise', () => {
    const { container } = renderCalendar({
      events: [
        eventNamed('link', '2026-06-10', { href: '/events/link' }),
        eventNamed('b', '2026-06-11'),
      ],
    });
    const anchor = cellFor(container, '2026-06-10').querySelector('a');
    expect(anchor?.getAttribute('href')).toBe('/events/link');
    const button = cellFor(container, '2026-06-11').querySelector(
      '.cinder-event-calendar__control',
    );
    expect(button?.tagName).toBe('BUTTON');
    expect(button?.getAttribute('type')).toBe('button');
  });
});

describe('EventCalendar today and outside days', () => {
  test('marks only today as the current date, with a text cue', () => {
    const { container } = renderCalendar();
    const current = container.querySelectorAll('[aria-current="date"]');
    expect(current).toHaveLength(1);
    expect(current[0]?.getAttribute('aria-label')).toContain('today');
    expect(current[0]).toBe(dayButton(container, TODAY));
  });

  test('outside days are muted and no day is current when today is elsewhere', () => {
    const { container } = renderCalendar({ today: '2027-03-03' });
    expect(cellFor(container, '2026-05-31').hasAttribute('data-outside')).toBe(true);
    expect(cellFor(container, '2026-06-01').hasAttribute('data-outside')).toBe(false);
    expect(container.querySelector('[aria-current="date"]')).toBeNull();
  });
});

describe('EventCalendar keyboard', () => {
  test('exactly one day is tabbable: today when visible, else the first', () => {
    const { container } = renderCalendar();
    expect(focusedDay(container)).toEqual([dayButton(container, TODAY)]);
    cleanup();
    const other = renderCalendar({ month: '2026-08' });
    expect(focusedDay(other.container)).toEqual([dayButton(other.container, '2026-08-01')]);
  });

  test('arrow keys move the roving tabindex and DOM focus by a day or a week', async () => {
    const { container } = renderCalendar();
    const start = dayButton(container, TODAY);
    start.focus();
    await key(start, 'ArrowRight');
    await settle(() => document.activeElement === dayButton(container, '2026-06-18'));
    expect(document.activeElement).toBe(dayButton(container, '2026-06-18'));
    expect(focusedDay(container)).toEqual([dayButton(container, '2026-06-18')]);
    await key(document.activeElement!, 'ArrowLeft');
    await settle(() => document.activeElement === dayButton(container, TODAY));
    await key(document.activeElement!, 'ArrowDown');
    await settle(() => document.activeElement === dayButton(container, '2026-06-24'));
    expect(document.activeElement).toBe(dayButton(container, '2026-06-24'));
    await key(document.activeElement!, 'ArrowUp');
    await settle(() => document.activeElement === dayButton(container, TODAY));
    expect(document.activeElement).toBe(dayButton(container, TODAY));
  });

  test('Home and End go to the week edges, honouring firstDayOfWeek', async () => {
    const { container } = renderCalendar({ firstDayOfWeek: 1 });
    const start = dayButton(container, TODAY);
    start.focus();
    await key(start, 'Home');
    await settle(() => document.activeElement === dayButton(container, '2026-06-15'));
    expect(document.activeElement).toBe(dayButton(container, '2026-06-15'));
    await key(document.activeElement!, 'End');
    await settle(() => document.activeElement === dayButton(container, '2026-06-21'));
    expect(document.activeElement).toBe(dayButton(container, '2026-06-21'));
  });

  test('crossing a month edge changes the month and calls onMonthChange', async () => {
    const months: string[] = [];
    const { container } = renderCalendar({
      today: '2026-06-30',
      onMonthChange: (value: string) => months.push(value),
    });
    const start = dayButton(container, '2026-06-30');
    start.focus();
    await key(start, 'ArrowRight');
    await settle(() => container.querySelector('h2')?.textContent?.includes('July') === true);
    expect(container.querySelector('h2')?.textContent?.trim()).toBe('July 2026');
    expect(months).toEqual(['2026-07']);
    await settle(() => document.activeElement === dayButton(container, '2026-07-01'));
    expect(document.activeElement).toBe(dayButton(container, '2026-07-01'));
  });

  test('PageDown and PageUp keep the day and clamp to the last day of the month', async () => {
    const { container } = renderCalendar({ month: '2026-01', today: '2026-01-31' });
    const start = dayButton(container, '2026-01-31');
    start.focus();
    await key(start, 'PageDown');
    await settle(() => container.querySelector('h2')?.textContent?.includes('February') === true);
    await settle(() => document.activeElement === dayButton(container, '2026-02-28'));
    expect(document.activeElement).toBe(dayButton(container, '2026-02-28'));
    await key(document.activeElement!, 'PageUp');
    await settle(() => container.querySelector('h2')?.textContent?.includes('January') === true);
    await settle(() => document.activeElement === dayButton(container, '2026-01-28'));
    expect(document.activeElement).toBe(dayButton(container, '2026-01-28'));
  });

  test('Enter on a day with events selects it and moves focus to its first chip', async () => {
    const days: string[] = [];
    const { container } = renderCalendar({
      events: [eventNamed('a', '2026-06-10'), eventNamed('b', '2026-06-10')],
      onDaySelect: (iso: string) => days.push(iso),
    });
    const day = dayButton(container, '2026-06-10');
    day.focus();
    await key(day, 'Enter');
    const chip = cellFor(container, '2026-06-10').querySelector<HTMLElement>(
      '[data-event-control]',
    )!;
    await settle(() => document.activeElement === chip);
    expect(days).toEqual(['2026-06-10']);
    expect(document.activeElement).toBe(chip);
    expect(chip.getAttribute('tabindex')).toBe('0');
  });

  test('Escape returns to the day button and the chips leave the tab order', async () => {
    const { container } = renderCalendar({ events: [eventNamed('a', '2026-06-10')] });
    const day = dayButton(container, '2026-06-10');
    day.focus();
    await key(day, 'Enter');
    const chip = cellFor(container, '2026-06-10').querySelector<HTMLElement>(
      '[data-event-control]',
    )!;
    await settle(() => document.activeElement === chip);
    await key(chip, 'Escape');
    await settle(() => document.activeElement === day);
    expect(document.activeElement).toBe(day);
    expect(chip.getAttribute('tabindex')).toBe('-1');
  });

  test('chips stay out of the tab order until their cell is entered', () => {
    const { container } = renderCalendar({ events: [eventNamed('a', '2026-06-10')] });
    const chip = cellFor(container, '2026-06-10').querySelector('[data-event-control]')!;
    expect(chip.getAttribute('tabindex')).toBe('-1');
  });

  test('Enter on a chip calls onEventSelect with the original event object', async () => {
    const selected: CalendarEvent[] = [];
    const original = eventNamed('a', '2026-06-10');
    const { container } = renderCalendar({
      events: [original],
      onEventSelect: (event: CalendarEvent) => selected.push(event),
    });
    const chip = cellFor(container, '2026-06-10').querySelector<HTMLElement>(
      '[data-event-control]',
    )!;
    await fireEvent.click(chip);
    expect(selected).toHaveLength(1);
    expect(selected[0]).toBe(original);
  });

  test('ArrowLeft and ArrowRight move between the day button and the entered cell controls', async () => {
    const { container } = renderCalendar({
      events: [eventNamed('a', '2026-06-10'), eventNamed('b', '2026-06-10')],
    });
    const day = dayButton(container, '2026-06-10');
    day.focus();
    await key(day, 'Enter');
    const [first, second] = [
      ...cellFor(container, '2026-06-10').querySelectorAll<HTMLElement>('[data-event-control]'),
    ];
    if (!first || !second) throw new Error('Expected two event controls on 2026-06-10.');
    await settle(() => document.activeElement === first);
    await key(first, 'ArrowRight');
    expect(document.activeElement).toBe(second);
    await key(second, 'ArrowRight');
    expect(document.activeElement).toBe(second);
    await key(second, 'ArrowLeft');
    expect(document.activeElement).toBe(first);
    await key(first, 'ArrowLeft');
    expect(document.activeElement).toBe(day);
    await key(first, 'ArrowLeft');
    expect(document.activeElement).toBe(day);
  });

  test('clicking a link chip calls onEventSelect and leaves navigation alone', async () => {
    const selected: CalendarEvent[] = [];
    const { container } = renderCalendar({
      events: [eventNamed('a', '2026-06-10', { href: '#target' })],
      onEventSelect: (event: CalendarEvent) => selected.push(event),
    });
    const anchor = cellFor(container, '2026-06-10').querySelector<HTMLAnchorElement>(
      'a[data-event-control]',
    )!;
    const notPrevented = await fireEvent.click(anchor);
    expect(selected).toHaveLength(1);
    expect(notPrevented).toBe(true);
  });

  test('Enter on a day without events only selects the day', async () => {
    const days: string[] = [];
    const picked: CalendarEvent[] = [];
    const { container } = renderCalendar({
      onDaySelect: (iso: string) => days.push(iso),
      onEventSelect: (event: CalendarEvent) => picked.push(event),
    });
    const day = dayButton(container, '2026-06-11');
    day.focus();
    await key(day, 'Enter');
    await tick();
    expect(days).toEqual(['2026-06-11']);
    expect(picked).toEqual([]);
    expect(document.activeElement).toBe(day);
  });

  test('clicking a day selects it', async () => {
    const days: string[] = [];
    const { container } = renderCalendar({ onDaySelect: (iso: string) => days.push(iso) });
    await fireEvent.click(dayButton(container, '2026-06-20'));
    expect(days).toEqual(['2026-06-20']);
  });
});

describe('EventCalendar toolbar and month change', () => {
  test('previous and next change the heading and call onMonthChange', async () => {
    const months: string[] = [];
    const { container, getByRole } = renderCalendar({
      onMonthChange: (value: string) => months.push(value),
    });
    await fireEvent.click(getByRole('button', { name: 'Next month' }));
    expect(container.querySelector('h2')?.textContent?.trim()).toBe('July 2026');
    await fireEvent.click(getByRole('button', { name: 'Previous month' }));
    await fireEvent.click(getByRole('button', { name: 'Previous month' }));
    expect(container.querySelector('h2')?.textContent?.trim()).toBe('May 2026');
    expect(months).toEqual(['2026-07', '2026-06', '2026-05']);
  });

  test('Today returns to the current month and is never disabled', async () => {
    const { container, getByRole } = renderCalendar();
    const todayButton = getByRole('button', { name: 'Today' }) as HTMLButtonElement;
    expect(todayButton.disabled).toBe(false);
    await fireEvent.click(getByRole('button', { name: 'Next month' }));
    await fireEvent.click(getByRole('button', { name: 'Next month' }));
    await fireEvent.click(todayButton);
    expect(container.querySelector('h2')?.textContent?.trim()).toBe('June 2026');
    expect(focusedDay(container)).toEqual([dayButton(container, TODAY)]);
  });

  test('bind:month follows the buttons', async () => {
    const { container, getByRole, getByTestId } = render(BindingHarness, {
      props: { initialMonth: '2026-06' },
    });
    await fireEvent.click(getByRole('button', { name: 'Next month' }));
    expect(getByTestId('bound-month').textContent).toBe('2026-07');
    expect(container.querySelector('h2')?.textContent?.trim()).toBe('July 2026');
  });

  test('a controlled month prop change shows the new month', async () => {
    const { container, rerender } = renderCalendar();
    await rerender({ month: '2026-09' });
    expect(container.querySelector('h2')?.textContent?.trim()).toBe('September 2026');
  });

  test('an invalid month falls back to the month of today', () => {
    const { container } = renderCalendar({ month: 'garbage' });
    expect(container.querySelector('h2')?.textContent?.trim()).toBe('June 2026');
  });

  test('announces the new month politely, and stays silent on first render', async () => {
    const { container, getByRole } = renderCalendar({
      events: [eventNamed('a', '2026-07-04')],
    });
    const region = container.querySelector('[role="status"]')!;
    expect(region.getAttribute('aria-live')).toBe('polite');
    await settle(() => false, 5);
    expect(region.textContent?.trim()).toBe('');
    await fireEvent.click(getByRole('button', { name: 'Next month' }));
    // The live region sets its text on the next task, so wait for it rather than for a turn.
    await waitFor(() => expect(region.textContent?.trim()).toBe('July 2026, 1 event'));
  });
});

describe('EventCalendar agenda', () => {
  const events: CalendarEvent[] = [
    eventNamed('conf', '2026-06-09', { end: '2026-06-10' }),
    eventNamed('lunch', '2026-06-17T12:00:00'),
    eventNamed('spill', '2026-06-30', { end: '2026-07-02' }),
  ];

  test('lists only in-month days that have events, with headings and every event', () => {
    const { container } = renderCalendar({ events, layout: 'agenda' });
    expect(container.querySelector('[role="grid"]')).toBeNull();
    const days = [...container.querySelectorAll('.cinder-event-calendar__agenda-day')];
    expect(days.map((day) => day.querySelector('time')?.getAttribute('datetime'))).toEqual([
      '2026-06-09',
      '2026-06-10',
      '2026-06-17',
      '2026-06-30',
    ]);
    for (const day of days) {
      const heading = day.querySelector('h3');
      expect(heading).not.toBeNull();
      expect(heading?.querySelector('time')?.getAttribute('datetime')).toMatch(/^2026-06-/);
    }
    expect(days[1]!.textContent).toContain('continues from previous day');
    expect(days[0]!.textContent).toContain('continues to next day');
    expect(days[2]!.querySelector('time.cinder-event-calendar__time')?.textContent).toBeTruthy();
  });

  test('marks today in the heading and keeps every chip in the normal tab order', () => {
    const { container } = renderCalendar({ events, layout: 'agenda' });
    const todayHeading = container.querySelector('.cinder-event-calendar__agenda-day[data-today]');
    expect(todayHeading?.querySelector('[aria-current="date"]')).not.toBeNull();
    expect(todayHeading?.textContent).toContain('(today)');
    for (const control of container.querySelectorAll('[data-event-control]')) {
      expect(control.hasAttribute('tabindex')).toBe(false);
    }
  });

  test('says so when the month has no events', () => {
    const { container } = renderCalendar({ layout: 'agenda' });
    expect(container.querySelector('.cinder-event-calendar__empty')?.textContent).toBe(
      'No events this month',
    );
  });

  test('the automatic layout renders both trees and the forced grid only the grid', () => {
    const auto = renderCalendar({ events });
    const root = auto.container.querySelector('.cinder-event-calendar')!;
    expect(root.getAttribute('data-layout')).toBe('auto');
    expect(auto.container.querySelector('[role="grid"]')).not.toBeNull();
    expect(auto.container.querySelector('.cinder-event-calendar__agenda')).not.toBeNull();
    cleanup();
    const grid = renderCalendar({ events, layout: 'grid' });
    expect(grid.container.querySelector('.cinder-event-calendar__agenda')).toBeNull();
  });
});

describe('EventCalendar structure', () => {
  test('names the group, merges classes, forwards rest props and sets the heading level', () => {
    const { container } = renderCalendar({
      label: 'Team calendar',
      class: 'custom',
      'data-testid': 'cal',
      headingLevel: 3,
    });
    const root = container.querySelector('[data-testid="cal"]')!;
    expect(root.getAttribute('aria-label')).toBe('Team calendar');
    expect(root.getAttribute('role')).toBe('group');
    expect(root.classList.contains('cinder-event-calendar')).toBe(true);
    expect(root.classList.contains('custom')).toBe(true);
    expect(container.querySelector('h3')?.textContent?.trim()).toBe('June 2026');
    expect(container.querySelector('h2')).toBeNull();
  });

  test('weekday headers are abbreviated visibly and fully named', () => {
    const { container } = renderCalendar();
    const header = container.querySelector('[role="columnheader"]')!;
    expect(header.querySelector('[aria-hidden="true"]')?.textContent).toBe('Sun');
    expect(header.querySelector('.cinder-sr-only')?.textContent).toBe('Sunday');
  });

  test('ids are unique across two instances', () => {
    const first = renderCalendar();
    const second = renderCalendar();
    const ids = [...document.querySelectorAll('[id]')].map((node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(first.container).not.toBe(second.container);
  });
});

describe('EventCalendar narrow cells and toolbar', () => {
  const stylesheet = Bun.file(new URL('./event-calendar.css', import.meta.url)).text();

  test('a chip title carries its full text, with the time, in a title attribute', () => {
    const { container } = renderCalendar({
      events: [
        eventNamed('a', '2026-06-10T14:00:00', { title: 'Design review with the whole team' }),
      ],
    });
    const title = cellFor(container, '2026-06-10').querySelector<HTMLElement>(
      '.cinder-event-calendar__title',
    )!;
    expect(title.getAttribute('title')).toContain('Design review with the whole team');
    expect(title.getAttribute('title')).not.toBe('Design review with the whole team');
  });

  test('a chip title wraps to two lines instead of one ellipsised line', async () => {
    const css = await stylesheet;
    const block = css.slice(css.indexOf('.cinder-event-calendar__title {'));
    const rule = block.slice(0, block.indexOf('}'));
    expect(rule).toContain('-webkit-line-clamp: 2');
    expect(rule).not.toContain('white-space: nowrap');
  });

  test('a chip never splits a word to sit beside its time', async () => {
    const css = await stylesheet;
    const title = css.slice(css.indexOf('.cinder-event-calendar__title {'));
    expect(title.slice(0, title.indexOf('}'))).toContain('overflow-wrap: break-word');
    expect(title.slice(0, title.indexOf('}'))).not.toContain('overflow-wrap: anywhere');
    const control = css.slice(css.indexOf('.cinder-event-calendar__control {'));
    expect(control.slice(0, control.indexOf('}'))).toContain('flex-wrap: wrap');
  });

  test('the more panel keeps a readable minimum width', async () => {
    const css = await stylesheet;
    const panel = css.slice(css.indexOf('.cinder-event-calendar__more-panel {'));
    expect(panel.slice(0, panel.indexOf('}'))).toContain('min-inline-size: 14rem');
  });

  test('clicking a day marks it selected, and only that day', async () => {
    const { container } = renderCalendar();
    const button = cellFor(container, '2026-06-18').querySelector<HTMLElement>('[data-day]')!;
    expect(container.querySelector('[data-selected]')).toBeNull();
    await fireEvent.click(button);
    await tick();
    const selected = [...container.querySelectorAll('[data-selected]')];
    expect(selected).toEqual([cellFor(container, '2026-06-18')]);
    expect(selected[0]!.getAttribute('aria-selected')).toBe('true');
    expect(cellFor(container, '2026-06-17').getAttribute('aria-selected')).toBe('false');
  });

  test('the toolbar wraps and keeps previous, next and Today together after the heading', async () => {
    const css = await stylesheet;
    const rule = css.slice(
      css.indexOf('.cinder-event-calendar__toolbar {'),
      css.indexOf('.cinder-event-calendar__navigation {'),
    );
    expect(rule).toContain('flex-wrap: wrap');
    const { container } = renderCalendar();
    const toolbar = container.querySelector('.cinder-event-calendar__toolbar')!;
    expect(toolbar.firstElementChild?.tagName).toBe('H2');
    expect(toolbar.querySelectorAll('.cinder-event-calendar__navigation > button')).toHaveLength(3);
  });
});
