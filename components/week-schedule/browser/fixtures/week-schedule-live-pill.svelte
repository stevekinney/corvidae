<script lang="ts">
  import { default as WeekSchedule } from '@lostgradient/week-schedule/components/week-schedule/index.ts';

  const note = 'Open studio with a shared kiln and glaze table';

  const week = [
    { day: 'Mon', start: '3', end: '6 pm', description: note },
    {
      day: 'Today',
      today: true,
      windows: [
        { start: '3', end: '6 pm', description: note, live: true },
        { start: '10 pm', end: '1 am', description: 'Late firing', endsNextDay: true },
      ],
    },
    { day: 'Wed', closed: true },
  ];

  const singles = [
    { day: 'Mon', start: '2:00 pm', end: '8:00 pm', description: note },
    { day: 'Tue', start: '2:00 pm', end: '8:00 pm', description: note, live: true },
    { day: 'Wed', closed: true },
    { day: 'Thu', start: '4:00 pm', end: '7:00 pm', live: true },
    {
      day: 'Fri',
      start: '10:00 pm',
      end: '12:00 am',
      endsNextDay: true,
      description: note,
      live: true,
    },
  ];
</script>

<!-- COR-3614: the live pill follows its time range and leaves the description alone. -->
<div class="example-frame">
  <div data-testid="full">
    <WeekSchedule label="Studio hours" rangeLabel="to" days={week} />
  </div>
  <div data-testid="column" class="column">
    <WeekSchedule label="Studio hours, column" rangeLabel="to" days={singles} />
  </div>
  <div data-testid="middle" class="middle">
    <WeekSchedule label="Studio hours, middle" rangeLabel="to" days={singles} />
  </div>
  <div data-testid="wide" class="wide">
    <WeekSchedule label="Studio hours, wide" rangeLabel="to" days={singles} />
  </div>
  <div data-testid="custom" class="wide">
    <WeekSchedule label="Studio hours, custom" liveLabel="Open" days={singles} />
  </div>
  <div data-testid="right-to-left" class="wide" dir="rtl">
    <WeekSchedule label="Studio hours, right to left" days={singles} />
  </div>
</div>

<style>
  .example-frame {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--cinder-space-6);
  }

  .column {
    inline-size: min(100%, calc(var(--cinder-space-1) * 89.5));
  }

  .middle {
    inline-size: min(100%, calc(var(--cinder-space-4) * 27));
  }

  .wide {
    inline-size: min(100%, calc(var(--cinder-space-4) * 45));
  }
</style>
