<script lang="ts">
  import {
    default as EventCalendar,
    type EventCalendarEvent,
  } from '@lostgradient/event-calendar/components/event-calendar/index.ts';

  // The sweep names the state it captures with `?fixture=`.
  const fixtureName = new URLSearchParams(location.search).get('fixture') ?? 'assertion';

  const events: EventCalendarEvent[] = [
    { id: 'recycling', title: 'Recycling pickup', start: '2026-11-09' },
    {
      id: 'dentist',
      title: 'Dentist, Dr. Osei',
      kind: 'Appointment',
      start: '2026-11-09T22:00:00Z',
      end: '2026-11-09T23:00:00Z',
    },
    { id: 'due', title: 'Submit the application', kind: 'Due', marked: true, start: '2026-11-10' },
    { id: 'birthday', title: 'Priya’s birthday', start: '2026-11-11' },
    {
      id: 'promise',
      title: 'Offsite budget feedback to Alex Chen',
      kind: 'You promised',
      marked: true,
      start: '2026-11-11',
    },
    {
      id: 'train',
      title: 'Night train',
      kind: 'Appointment',
      start: '2026-11-13T22:30:00',
      end: '2026-11-14T06:15:00',
    },
  ];
</script>

<div data-testid="calendar-container">
  <EventCalendar
    label="Week"
    layout="days"
    dayCount={fixtureName === 'three-days' ? 3 : 7}
    startDate="2026-11-09"
    today="2026-11-09"
    timeZone="America/Los_Angeles"
    emptyDaysVisible={false}
    events={fixtureName === 'nothing-listed' ? [] : events}
  />
</div>
