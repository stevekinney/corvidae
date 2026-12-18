<script lang="ts" module>
  export const title = 'Month with events';
  export const description =
    'About fifteen events across June 2026: several tones, timed and all-day events, a three-day conference, an event across midnight, a link, month-edge events, and one crowded day whose extra events open in a popover.';
</script>

<script lang="ts">
  import { EventCalendar, type EventCalendarEvent } from '@lostgradient/cinder';

  const events: EventCalendarEvent[] = [
    { id: 'standup-1', title: 'Standup', start: '2026-06-04T09:30:00', tone: 'neutral' },
    { id: 'review', title: 'Design review', start: '2026-06-04T14:00:00', tone: 'accent' },
    {
      id: 'conference',
      title: 'Cinder conference',
      start: '2026-06-09',
      end: '2026-06-11',
      tone: 'accent',
    },
    {
      id: 'deploy',
      title: 'Overnight deploy',
      start: '2026-06-12T22:00:00',
      end: '2026-06-13T01:00:00',
      tone: 'warning',
    },
    { id: 'launch', title: 'Launch day', start: '2026-06-15', tone: 'success' },
    {
      id: 'docs',
      title: 'Read the release notes',
      start: '2026-06-16',
      tone: 'neutral',
      href: '#release-notes',
    },
    { id: 'planning', title: 'Planning', start: '2026-06-18T10:00:00', tone: 'neutral' },
    { id: 'interviews', title: 'Interviews', start: '2026-06-18T11:00:00', tone: 'accent' },
    { id: 'lunch', title: 'Team lunch', start: '2026-06-18T12:30:00', tone: 'success' },
    { id: 'incident', title: 'Incident review', start: '2026-06-18T15:00:00', tone: 'danger' },
    { id: 'retro', title: 'Retrospective', start: '2026-06-18T16:30:00', tone: 'neutral' },
    { id: 'offsite', title: 'Offsite', start: '2026-06-22', end: '2026-06-23', tone: 'success' },
    { id: 'freeze', title: 'Code freeze', start: '2026-06-29', end: '2026-07-02', tone: 'danger' },
    { id: 'month-end', title: 'Month-end close', start: '2026-06-30', tone: 'warning' },
    { id: 'holiday', title: 'Independence Day', start: '2026-07-04', tone: 'neutral' },
  ];
</script>

<div style="max-inline-size: 60rem;">
  <EventCalendar month="2026-06" today="2026-06-17" {events} />
</div>
