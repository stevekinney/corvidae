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

<!-- Each time takes its direction from its own words and is isolated from the other, so an English
     "2:00 pm" reads in that order in a right-to-left container, while the range's two ends still
     follow the container. The word between them is isolated too, or an English one joins the end
     time and "next day" into one left-to-right run (COR-3623). -->
{#snippet times(window: Partial<WeekScheduleWindow>)}
  <span class="cinder-week-schedule__times"
    ><time dir="auto">{window.start}</time>{' '}<bdi>{rangeLabel}</bdi>{' '}<time dir="auto"
      >{window.end}</time
    >{#if window.endsNextDay}<span class="cinder-week-schedule__next-day">{' next day'}</span
      >{/if}</span
  >
{/snippet}

<!-- The range and, beside it, the pill: read in that order, and the range alone never breaks. -->
{#snippet when(window: Partial<WeekScheduleWindow>, closed: boolean)}
  <span class="cinder-week-schedule__when">
    {#if closed}
      <span class="cinder-week-schedule__times cinder-week-schedule__closed">{closedLabel}</span>
    {:else}
      {@render times(window)}
    {/if}
    {#if window.live}<span class="cinder-week-schedule__live">{liveLabel}</span>{/if}
  </span>
{/snippet}

{#snippet description(window: Partial<WeekScheduleWindow>)}
  <span class="cinder-week-schedule__description">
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
        {@render when(entry, true)}
        {@render description(entry)}
      {:else if entry.windows?.length}
        {#each entry.windows as window, position (position)}
          <span class="cinder-week-schedule__window">
            {@render when(window, false)}
            {@render description(window)}
          </span>
        {/each}
      {:else}
        {@render when(entry, false)}
        {@render description(entry)}
      {/if}
    </li>
  {/each}
</ol>
