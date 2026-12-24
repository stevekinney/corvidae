<script lang="ts" module>
  export type {
    WeekScheduleDay,
    WeekScheduleProps,
    WeekScheduleWindow,
  } from './week-schedule.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { WeekScheduleProps, WeekScheduleWindow } from './week-schedule.types.ts';
  import './week-schedule.css';

  let {
    days,
    label,
    liveLabel = 'On now',
    closedLabel = 'Closed',
    rangeLabel = '–',
    class: className,
    ...rest
  }: WeekScheduleProps = $props();
</script>

{#snippet times(window: Partial<WeekScheduleWindow>)}
  <span class="cinder-week-schedule__times"
    ><time>{window.start}</time>{` ${rangeLabel} `}<time>{window.end}</time
    >{#if window.endsNextDay}<span class="cinder-week-schedule__next-day">{' next day'}</span
      >{/if}</span
  >
{/snippet}

{#snippet description(window: Partial<WeekScheduleWindow>)}
  <span class="cinder-week-schedule__description">
    {#if window.live}<span class="cinder-week-schedule__live">{liveLabel}</span>{/if}
    {#if window.description}{window.description}{/if}
  </span>
{/snippet}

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
        {@render description(entry)}
      {:else if entry.windows?.length}
        {#each entry.windows as window, position (position)}
          <span class="cinder-week-schedule__window">
            {@render times(window)}
            {@render description(window)}
          </span>
        {/each}
      {:else}
        {@render times(entry)}
        {@render description(entry)}
      {/if}
    </li>
  {/each}
</ol>
