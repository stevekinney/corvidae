<script lang="ts" module>
  export const title = 'Every few days or weeks';
  export const description =
    'A calendar interval counts dates from a start date, in the schedule’s own time zone. It has no time of day. Offer it by naming it in repeatsOptions.';
</script>

<script lang="ts">
  import { ScheduleBuilder, type ScheduleFire, type ScheduleValue } from '@lostgradient/cinder';

  let value = $state<ScheduleValue>({
    calendarInterval: { unit: 'weeks', count: 2, startDate: '2026-12-15' },
    timeZone: 'America/Los_Angeles',
  });

  const dayFormat = new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });

  // A calendar date has no clock, so stepping whole days in UTC never meets a clock change.
  function computeNextFires(current: ScheduleValue, count: number): ScheduleFire[] {
    if (!('calendarInterval' in current)) return [];
    const { unit, count: every, startDate } = current.calendarInterval;
    const [year = 0, month = 1, day = 1] = startDate.split('-').map(Number);
    const step = every * (unit === 'weeks' ? 7 : 1);
    return Array.from({ length: count }, (_, index) => {
      const date = new Date(Date.UTC(year, month - 1, day + index * step));
      return { id: date.toISOString(), label: dayFormat.format(date) };
    });
  }
</script>

<ScheduleBuilder
  {value}
  onValueChange={(next) => (value = next)}
  repeatsOptions={['calendar-interval', 'after-completion']}
  {computeNextFires}
  previewCount={3}
  label="Watering schedule"
/>
