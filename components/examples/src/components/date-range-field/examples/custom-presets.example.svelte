<script lang="ts" module>
  export const title = 'Custom presets';
  export const description =
    'Consumer-supplied presets with labels suited to a billing or audit log context.';
</script>

<script lang="ts">
  import {
    type DateRangeDatePreset,
    DateRangeField,
    type DateRangeValue,
  } from '@lostgradient/cinder';

  let range: DateRangeValue = $state({ start: undefined, end: undefined });

  function formatLocalDate(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  const presets: DateRangeDatePreset[] = [
    {
      id: 'today',
      label: 'Today',
      resolve: () => {
        const today = formatLocalDate(new Date());
        return { start: today, end: today };
      },
    },
    {
      id: 'this-week',
      label: 'This week',
      resolve: () => {
        const now = new Date();
        // The calendar grid starts its week on Sunday, so the preset does too: they must agree.
        const sunday = new Date(now);
        sunday.setDate(now.getDate() - now.getDay());
        return {
          start: formatLocalDate(sunday),
          end: formatLocalDate(now),
        };
      },
    },
    {
      id: 'this-month',
      label: 'This month',
      resolve: () => {
        const now = new Date();
        const start = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
        return { start, end: formatLocalDate(now) };
      },
    },
    {
      id: 'this-quarter',
      label: 'This quarter',
      resolve: () => {
        const now = new Date();
        const quarterStartMonth = Math.floor(now.getMonth() / 3) * 3;
        const start = new Date(now.getFullYear(), quarterStartMonth, 1);
        return {
          start: formatLocalDate(start),
          end: formatLocalDate(now),
        };
      },
    },
  ];
</script>

<DateRangeField
  id="custom-presets-range"
  label="Report period"
  {presets}
  bind:value={range}
  description="Select the period to include in this report."
/>
