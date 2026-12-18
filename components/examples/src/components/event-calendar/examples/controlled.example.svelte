<script lang="ts" module>
  export const title = 'Controlled month';
  export const description =
    'Bind the visible month and show the selected event elsewhere on the page.';
</script>

<script lang="ts">
  import { EventCalendar, type EventCalendarEvent } from '@lostgradient/cinder';

  const events: EventCalendarEvent[] = [
    { id: 'standup', title: 'Standup', start: '2026-06-04T09:30:00' },
    {
      id: 'conference',
      title: 'Cinder conference',
      start: '2026-06-09',
      end: '2026-06-11',
      tone: 'accent',
    },
    { id: 'launch', title: 'Launch day', start: '2026-06-15', tone: 'success' },
    { id: 'freeze', title: 'Code freeze', start: '2026-06-29', end: '2026-07-02', tone: 'danger' },
    { id: 'holiday', title: 'Independence Day', start: '2026-07-04' },
  ];

  let month = $state('2026-06');
  let selected = $state<EventCalendarEvent | undefined>();
</script>

<div style="display: grid; gap: 1rem; max-inline-size: 60rem;">
  <EventCalendar
    bind:month
    today="2026-06-17"
    {events}
    onEventSelect={(event) => (selected = event)}
  />
  <dl style="display: grid; grid-template-columns: max-content 1fr; gap: 0.25rem 1rem; margin: 0;">
    <dt>Month</dt>
    <dd style="margin: 0;"><code>{month}</code></dd>
    <dt>Selected event</dt>
    <dd style="margin: 0;">{selected ? selected.title : 'None yet'}</dd>
    {#if selected}
      <dt>Dates</dt>
      <dd style="margin: 0;">{selected.start}{selected.end ? ` to ${selected.end}` : ''}</dd>
      <dt>Tone</dt>
      <dd style="margin: 0;">{selected.tone ?? 'neutral'}</dd>
    {/if}
  </dl>
</div>
