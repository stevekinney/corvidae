<script lang="ts">
  import { default as WeekSchedule } from '@lostgradient/week-schedule/components/week-schedule/index.ts';

  const days = [
    { day: 'Wed', start: '3', end: '6 pm', description: '$8 classics and $6 house wine' },
    {
      day: 'Today',
      today: true,
      windows: [
        { start: '3', end: '6 pm', description: '$8 classics and $6 house wine', live: true },
        {
          start: '10 pm',
          end: '1 am',
          description: 'Late night: $5 well drinks',
          endsNextDay: true,
        },
      ],
    },
  ];

  /** COR-3623: one range in each script, and one of digits alone. */
  const scripts = [
    { day: 'English', start: '2:00 pm', end: '8:00 pm' },
    { day: 'Hebrew', start: '2:00 אחה״צ', end: '8:00 בערב' },
    { day: 'Arabic', start: '٢:٠٠ م', end: '٨:٠٠ م' },
    { day: 'Digits', start: '14:00', end: '20:00' },
    { day: 'Late', start: '10:00 pm', end: '1:00 am', endsNextDay: true },
  ];
</script>

<!-- COR-3558: a day with two windows, in a phone-width container and a wide one. -->
<div class="example-frame">
  <div data-testid="phone" class="phone">
    <WeekSchedule label="Every happy hour, phone" rangeLabel="to" {days} />
  </div>
  <div data-testid="narrow" class="narrow">
    <WeekSchedule label="Every happy hour" rangeLabel="to" {days} />
  </div>
  <div data-testid="wide" class="wide">
    <WeekSchedule label="Every happy hour, wide" rangeLabel="to" {days} />
  </div>
  <!-- COR-3623: the same ranges right to left, with the dash and with a word between them. -->
  <div data-testid="scripts-dash" class="narrow" dir="rtl">
    <WeekSchedule label="Opening hours, right to left" days={scripts} />
  </div>
  <div data-testid="scripts-word" class="narrow" dir="rtl">
    <WeekSchedule label="Opening hours with a word, right to left" rangeLabel="to" days={scripts} />
  </div>
</div>

<style>
  .example-frame {
    display: grid;
    gap: var(--cinder-space-6);
  }

  .phone {
    inline-size: calc(var(--cinder-space-4) * 20);
  }

  .narrow {
    inline-size: calc(var(--cinder-space-4) * 22);
  }

  .wide {
    inline-size: calc(var(--cinder-space-4) * 45);
  }
</style>
