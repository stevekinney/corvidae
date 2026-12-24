<script lang="ts" module>
  export const title = 'A window that crosses midnight';
  export const description =
    'Set endsNextDay when the window ends after midnight. A day with two windows takes them as windows, and rangeLabel sets the words between a start and an end.';
</script>

<script lang="ts">
  import { WeekSchedule } from '@lostgradient/cinder';
</script>

<WeekSchedule
  label="Late night"
  rangeLabel="to"
  days={[
    {
      day: 'Fri',
      windows: [
        { start: '4:00 pm', end: '7:00 pm', description: 'Draft pints' },
        { start: '10:00 pm', end: '2:00 am', endsNextDay: true, description: 'Late-night menu' },
      ],
    },
    {
      day: 'Sat',
      start: '10:00 pm',
      end: '2:00 am',
      endsNextDay: true,
      description: 'Late-night menu',
    },
  ]}
/>
