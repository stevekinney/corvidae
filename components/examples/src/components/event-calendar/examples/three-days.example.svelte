<script lang="ts" module>
  export const title = 'Three days, with your own toolbar';
  export const description =
    'Three days suit a tablet. The toolbar snippet replaces the built-in one and is given the visible days and the moves; dayLabel words each heading.';
</script>

<script lang="ts">
  import { Button, EventCalendar, type EventCalendarEvent } from '@lostgradient/cinder';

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

  const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' });

  function dayLabel({ date, today }: { date: string; today: boolean }): string {
    const name = `${weekday.format(new Date(date))} ${Number(date.slice(8))}`;
    return today ? `${name}, today` : name;
  }
</script>

<EventCalendar
  label="Three days"
  layout="days"
  dayCount={3}
  startDate="2026-11-09"
  today="2026-11-09"
  timeZone="America/Los_Angeles"
  {dayLabel}
  {events}
>
  {#snippet toolbar({ label, previous, next, today })}
    <div
      style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem;"
    >
      <h2 style="margin: 0; font-size: var(--cinder-text-lg);">{label}</h2>
      <div style="display: flex; gap: 0.5rem;">
        <Button variant="secondary" label="Earlier" onclick={previous} />
        <Button variant="secondary" label="Today" onclick={today} />
        <Button variant="secondary" label="Later" onclick={next} />
      </div>
    </div>
  {/snippet}
</EventCalendar>
