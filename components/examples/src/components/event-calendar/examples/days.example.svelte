<script lang="ts" module>
  export const title = 'A week of days';
  export const description =
    'Seven days side by side in Pacific time. Timed entries are filled, all-day entries sit on the inset surface, and dates to know about have a dashed outline and name their kind. In a narrow container the week is a list, here without its empty days.';
</script>

<script lang="ts">
  import { EventCalendar, type EventCalendarEvent } from '@lostgradient/cinder';

  const events: EventCalendarEvent[] = [
    { id: 'recycling', title: 'Recycling pickup', start: '2026-11-09' },
    {
      id: 'dentist',
      title: 'Dentist, Dr. Osei',
      kind: 'Appointment',
      start: '2026-11-09T14:00:00',
      end: '2026-11-09T15:00:00',
    },
    {
      id: 'estimate',
      title: 'Alex Rivera: estimate',
      kind: 'Follow up',
      marked: true,
      start: '2026-11-09',
    },
    {
      id: 'application',
      title: 'Submit the renovation application',
      kind: 'Due',
      marked: true,
      start: '2026-11-10',
    },
    { id: 'birthday', title: 'Priya’s birthday', start: '2026-11-11' },
    // An absolute instant: 10:00 AM in Los Angeles, whatever zone the reader is in.
    {
      id: 'one-to-one',
      title: '1:1 with Alex Chen',
      kind: 'Appointment',
      start: '2026-11-12T18:00:00Z',
      end: '2026-11-12T18:30:00Z',
    },
    { id: 'trip', title: 'Coast trip', start: '2026-11-13', end: '2026-11-14' },
  ];
</script>

<EventCalendar
  label="Week"
  layout="days"
  startDate="2026-11-09"
  today="2026-11-09"
  firstDayOfWeek={1}
  timeZone="America/Los_Angeles"
  emptyDaysVisible={false}
  {events}
/>
