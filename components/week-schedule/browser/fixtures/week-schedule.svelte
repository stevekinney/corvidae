<script lang="ts">
  import { default as WeekSchedule } from '@lostgradient/week-schedule/components/week-schedule/index.ts';
</script>

<WeekSchedule
  label="Happy hour"
  days={[
    { day: 'Mon', start: '2:00 pm', end: '8:00 pm', description: 'Half-price wells' },
    {
      day: 'Tue',
      start: '2:00 pm',
      end: '8:00 pm',
      description: 'Taco and margarita special',
      today: true,
      live: true,
    },
    { day: 'Wed', start: '4:00 pm', end: '7:00 pm', description: 'Draft pints' },
    {
      day: 'Fri',
      start: '10:00 pm',
      end: '2:00 am',
      endsNextDay: true,
      description: 'Late-night menu',
    },
  ]}
/>
