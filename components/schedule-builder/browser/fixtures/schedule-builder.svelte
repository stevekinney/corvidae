<script lang="ts">
  import {
    default as ScheduleBuilder,
    type ScheduleFire,
    type ScheduleValue,
  } from '@lostgradient/schedule-builder/components/schedule-builder/index.ts';

  // The sweep names the state it captures with `?fixture=`.
  const fixtureName = new URLSearchParams(location.search).get('fixture') ?? 'assertion';

  const timeZone = 'America/Los_Angeles';

  function valueFor(name: string): ScheduleValue {
    if (name.startsWith('after-completion')) {
      return { afterCompletion: { unit: 'days', count: 90 }, timeZone };
    }
    if (name.startsWith('calendar-interval')) {
      const startDate = name.endsWith('invalid') ? '2026-02-30' : '2026-11-09';
      return { calendarInterval: { unit: 'days', count: 3, startDate }, timeZone };
    }
    return { cron: '0 9 * * 1-5', timeZone };
  }

  let value = $state(valueFor(fixtureName));

  // Cinder ships no date math — a real app would bring its own cron library here.
  // Labels are illustrative static strings, not computed dates.
  function computeNextFires(current: ScheduleValue, count: number): ScheduleFire[] {
    if ('calendarInterval' in current) {
      return Array.from({ length: count }, (_, index) => ({
        id: `day-${index}`,
        label: `Date ${index + 1}`,
      }));
    }
    if ('afterCompletion' in current) return [];
    const cadence =
      'every' in current ? `every ${current.every.count} ${current.every.unit}` : current.cron;
    return Array.from({ length: count }, (_, index) => ({
      id: `fire-${index}`,
      label: `Fire ${index + 1} — ${cadence}`,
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
  {...fixtureName.startsWith('after-completion')
    ? { repeatsOptions: ['after-completion'] as const, timeZoneVisible: false }
    : {}}
  {...fixtureName === 'after-completion-words'
    ? {
        variant: 'compact' as const,
        afterCompletionUnits: ['days'] as const,
        afterCompletionText: { before: 'Next one appears', after: 'after I complete this one' },
      }
    : {}}
  label="Data sync schedule"
/>
