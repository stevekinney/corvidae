<script lang="ts" module>
  export const title = 'Custom days';
  export const description =
    'Custom days shows At beside one joined seven-button group, Mon to Sun, with the chosen days (here Mon, Wed and Fri) filled in the accent colour. Runs reads the days back and lists the next runs, which follow the chosen days.';
</script>

<script lang="ts">
  import { ScheduleBuilder, type ScheduleFire, type ScheduleValue } from '@lostgradient/cinder';

  let value = $state<ScheduleValue>({ cron: '0 9 * * 1,3,5', timeZone: 'America/Chicago' });

  // The weekdays a cron day-of-week field names: a list of numbers and ranges, 0 for Sunday.
  function chosenWeekdays(cron: string): Set<number> {
    const field = cron.trim().split(/\s+/)[4] ?? '*';
    if (field === '*') return new Set([0, 1, 2, 3, 4, 5, 6]);
    const days = new Set<number>();
    for (const part of field.split(',')) {
      const [from, to = from] = part.split('-').map(Number);
      for (let day = from!; day <= to!; day += 1) days.add(day % 7);
    }
    return days;
  }

  // Cinder ships no date math: a real app would bring its own cron library here. This one counts
  // forward from the same fixed Tuesday (15 December 2026) as every other example, so the list
  // always agrees with the chosen days and the page shows one date base.
  function computeNextFires(current: ScheduleValue, count: number): ScheduleFire[] {
    // An interval has no weekdays to follow, so this example previews nothing for one.
    if (!('cron' in current)) return [];
    const weekdays = chosenWeekdays(current.cron);
    const fires: ScheduleFire[] = [];
    for (let offset = 1; offset < 15 && fires.length < count; offset += 1) {
      const date = new Date(Date.UTC(2026, 11, 15 + offset));
      if (!weekdays.has(date.getUTCDay())) continue;
      const day = date.toLocaleDateString('en-US', {
        timeZone: 'UTC',
        weekday: 'short',
        month: 'short',
        day: 'numeric',
      });
      fires.push({ id: day, label: `${day}, 9:00 AM` });
    }
    return fires;
  }
</script>

<ScheduleBuilder
  {value}
  onValueChange={(next) => (value = next)}
  {computeNextFires}
  previewCount={3}
  label="Inbox check schedule"
/>
