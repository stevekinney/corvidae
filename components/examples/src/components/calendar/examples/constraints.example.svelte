<script lang="ts" module>
  export const title = 'Limits and unavailable days';
  export const description =
    'min and max keep the month arrows and the days inside a window; disabledDate greys out single days (here, weekends) that cannot be picked.';
</script>

<script lang="ts">
  import { Calendar } from '@lostgradient/cinder';

  let value = $state<string | undefined>('2026-06-17');

  function isWeekend(isoDate: string): boolean {
    const day = new Date(`${isoDate}T00:00:00`).getDay();
    return day === 0 || day === 6;
  }
</script>

<div style="display: grid; gap: var(--cinder-space-3); max-inline-size: 22rem;">
  <Calendar bind:value min="2026-06-08" max="2026-07-24" disabledDate={isWeekend} />
  <code>{value ?? 'undefined'}</code>
</div>
