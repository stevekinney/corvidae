<script lang="ts" module>
  export type { WeekScheduleDay, WeekScheduleProps } from './week-schedule.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { WeekScheduleProps } from './week-schedule.types.ts';
  import './week-schedule.css';

  let {
    days,
    label,
    liveLabel = 'On now',
    closedLabel = 'Closed',
    class: className,
    ...rest
  }: WeekScheduleProps = $props();
</script>

<ol {...rest} class={classNames('cinder-week-schedule', className)} aria-label={label}>
  {#each days as entry, index (index)}
    <li
      class="cinder-week-schedule__row"
      data-today={entry.today ? '' : undefined}
      aria-current={entry.today ? 'date' : undefined}
    >
      <span class="cinder-week-schedule__day">{entry.day}</span>
      {#if entry.closed}
        <span class="cinder-week-schedule__times cinder-week-schedule__closed">{closedLabel}</span>
      {:else}
        <span class="cinder-week-schedule__times"
          ><time>{entry.start}</time>{' – '}<time>{entry.end}</time>{#if entry.endsNextDay}<span
              class="cinder-week-schedule__next-day">{' next day'}</span
            >{/if}</span
        >
      {/if}
      <span class="cinder-week-schedule__description">
        {#if entry.live}<span class="cinder-week-schedule__live">{liveLabel}</span>{/if}
        {#if entry.description}{entry.description}{/if}
      </span>
    </li>
  {/each}
</ol>
