<script lang="ts" module>
  export const title = 'Agenda layout';
  export const description =
    'In a container narrower than 40rem the grid becomes a list of the days that have events. The second instance forces the agenda in a wide container.';
</script>

<script lang="ts">
  import { EventCalendar, type EventCalendarEvent } from '@lostgradient/cinder';

  const events: EventCalendarEvent[] = [
    { id: 'standup', title: 'Standup', start: '2026-06-04T09:30:00' },
    { id: 'review', title: 'Design review', start: '2026-06-04T14:00:00', tone: 'accent' },
    {
      id: 'conference',
      title: 'Cinder conference',
      start: '2026-06-09',
      end: '2026-06-11',
      tone: 'accent',
    },
    { id: 'launch', title: 'Launch day', start: '2026-06-17', tone: 'success' },
    { id: 'freeze', title: 'Code freeze', start: '2026-06-29', end: '2026-07-02', tone: 'danger' },
  ];
</script>

<div style="display: grid; gap: 2rem;">
  <div style="max-inline-size: 22rem;">
    <EventCalendar label="Narrow container" month="2026-06" today="2026-06-17" {events} />
  </div>
  <div style="max-inline-size: 60rem;">
    <EventCalendar
      label="Forced agenda"
      layout="agenda"
      month="2026-06"
      today="2026-06-17"
      {events}
    />
  </div>
</div>
