<script lang="ts" module>
  export const title = 'Every few minutes or hours';
  export const description =
    'An interval counts from the start of the schedule, so an uneven one such as every 7 hours is exact. It emits an every value rather than a cron, and At and Time zone are hidden because no zone applies.';
</script>

<script lang="ts">
  import { ScheduleBuilder, type ScheduleFire, type ScheduleValue } from '@lostgradient/cinder';

  let value = $state<ScheduleValue>({
    every: { unit: 'hours', count: 7 },
    timeZone: 'UTC',
  });

  // Cinder ships no date math: a real app would bring its own cron library here. This sample
  // steps forward from a fixed Tuesday (15 December 2026) for the shapes the builder produces,
  // so each row is a dated wall-clock run time in the schedule's own zone that changes with it.
  const sampleFormat = new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'UTC',
  });
  const start = Date.UTC(2026, 11, 15);
  const hourMs = 3_600_000;

  function sampleRuns(current: ScheduleValue, count: number): number[] {
    if ('every' in current) {
      const step = current.every.count * (current.every.unit === 'hours' ? hourMs : 60_000);
      return Array.from({ length: count }, (_, index) => start + (index + 1) * step);
    }
    if (!('cron' in current)) return [];
    const [minute = '0', hour = '0', , , weekdays = '*'] = current.cron.split(' ');
    const hourStep = hour.startsWith('*/') ? Number(hour.slice(2)) : 24;
    const hours =
      hourStep < 24
        ? Array.from({ length: 24 / hourStep }, (_, i) => i * hourStep)
        : [Number(hour)];
    const allowed = new Set<number>();
    for (const part of weekdays === '*' ? ['0-6'] : weekdays.split(',')) {
      const [first = 0, last = first] = part.split('-').map(Number);
      for (let day = first; day <= last; day += 1) allowed.add(day);
    }
    const runs: number[] = [];
    for (let day = 0; day < 14; day += 1) {
      if (!allowed.has((2 + day) % 7)) continue;
      for (const runHour of hours) {
        const run = start + day * 24 * hourMs + runHour * hourMs + Number(minute) * 60_000;
        if (run > start) runs.push(run);
      }
    }
    return runs.slice(0, count);
  }

  function computeNextFires(current: ScheduleValue, count: number): ScheduleFire[] {
    return sampleRuns(current, count).map((run) => ({
      id: String(run),
      label: sampleFormat.format(run),
    }));
  }

  function handleChange(next: ScheduleValue): void {
    value = next;
  }
</script>

<ScheduleBuilder
  {value}
  onValueChange={handleChange}
  {computeNextFires}
  label="Health check schedule"
/>
