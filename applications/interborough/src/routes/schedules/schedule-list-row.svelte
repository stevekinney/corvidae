<script lang="ts">
  /**
   * One schedule as a row of the Schedules list, Cinder's status-first two-line row: the status dot
   * and word, the bold title and the next run on line one, and line two kind first. The whole row is
   * the link to the schedule, so there is no menu of actions here: pausing, editing and deleting
   * are on the schedule's own page. On a phone the status moves to line two beside the kind and the
   * next run stays at the right of line one, and a third line says why the schedule will not run
   * and what happened last, ending in the cadence, wrapping so nothing on it is cut.
   */
  import { StackedListItem, StatusDot } from '@lostgradient/cinder';

  import { router, scheduleDetailPath } from '../../lib/router.svelte.ts';
  import ScheduleLastFire from './schedule-last-fire.svelte';
  import ScheduleLine from './schedule-line.svelte';
  import type { ScheduleRow } from './schedule-row-model.ts';

  interface Props {
    row: ScheduleRow;
    /** The viewport is a phone: the status leads line two, and a third line says the rest. */
    phone: boolean;
    waitingRunIds: ReadonlySet<string>;
  }

  let { row, phone, waitingRunIds }: Props = $props();

  const next = $derived(phone ? row.nextPhone : row.next);
  // A schedule that missed runs says so instead, and one that never ran has nothing to say.
  const showLastRan = $derived(row.statusKey !== 'missed' && row.lastFireAt !== undefined);
  // The fixed part of line two. Its desktop last-run tail is supplied by the last-run read.
  const lineTwoText = $derived(
    (phone ? row.phoneLineTwo : row.lineTwo)
      .map((segment) => segment.map((part) => part.text).join(''))
      .join(', '),
  );
  const statusText = $derived(
    row.statusKey === 'missed' ? `${row.statusWord} ${row.missedCount}` : row.statusWord,
  );
</script>

<ScheduleLastFire
  scheduleId={row.id}
  lastFireAt={phone && !showLastRan ? undefined : row.lastFireAt}
  {waitingRunIds}
  {phone}
>
  {#snippet children(lastRunText, lastRun)}
    {#snippet phoneDetail()}
      {#snippet phoneTail()}
        {#if showLastRan}{@render lastRun()}{', '}{/if}
        {row.phoneCadence}
      {/snippet}
      <span data-testid="schedule-line-three">
        <ScheduleLine segments={row.phoneLineThree} tail={phoneTail} />
      </span>
    {/snippet}

    <StackedListItem
      href={router.href(scheduleDetailPath(row.id))}
      tooltip={row.title}
      metaTooltip={phone ? `${statusText} ${lineTwoText}` : `${lineTwoText}, ${lastRunText}`}
      {...phone ? { detail: phoneDetail } : {}}
      data-schedule={row.id}
      data-kind={row.kind.kind}
      data-status={row.status}
      data-status-key={row.statusKey}
      data-status-word={row.statusWord}
    >
      {#snippet status()}<StatusDot
          word={row.statusWord}
          {...row.statusKey === 'missed' ? { qualifier: row.missedCount } : {}}
          size="sm"
        />{/snippet}
      {#snippet title()}{row.title}{/snippet}
      {#snippet time()}
        <span class="ib-schedule-next" data-tone={next.tone} data-testid="schedule-next"
          >{next.text}</span
        >
      {/snippet}
      {#snippet meta()}
        {#if phone}
          <ScheduleLine segments={row.phoneLineTwo} />
        {:else}
          <ScheduleLine segments={row.lineTwo} tail={lastRun} />
        {/if}
      {/snippet}
    </StackedListItem>
  {/snippet}
</ScheduleLastFire>
