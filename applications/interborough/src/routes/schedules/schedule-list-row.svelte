<script lang="ts">
  /**
   * One schedule as a row of the Schedules list, Cinder's status-first two-line row: the status dot
   * and word, the bold title and the next run on line one. Line two is three columns that line up
   * down the list, the cadence, what it runs, and the last run, and a line under it says why the
   * schedule will not start. The whole row is the link to the schedule, so there is no menu of
   * actions here: pausing, editing and deleting are on the schedule's own page. On a phone the
   * status moves to the start of line two with the cadence beside it, and under them is a short line
   * for what matters next: why the schedule will not run or, when nothing stops it, its next run;
   * then how the last run ended. What it runs and as whom is on the schedule's page and in the row's
   * tooltip, so a phone's list stays a list and not a page of facts (owner, 2026-12-23).
   */
  import { StackedListItem, StatusDot } from '@lostgradient/cinder';

  import { router, scheduleDetailPath } from '~/src/lib/router.svelte.ts';
  import ScheduleLastFire from './schedule-last-fire.svelte';
  import type { ScheduleRow } from './schedule-row-model.ts';

  interface Props {
    row: ScheduleRow;
    /** The viewport is a phone: the status leads line two, and a third line says the rest. */
    phone: boolean;
    waitingRunIds: ReadonlySet<string>;
  }

  let { row, phone, waitingRunIds }: Props = $props();

  // A phone's next run, or nothing for a schedule that has none.
  const next = $derived(row.nextPhone);
  // A schedule that missed runs says so instead, and one that never ran has nothing to say.
  const showLastRan = $derived(row.statusKey !== 'missed' && row.lastFireAt !== undefined);
  // An active schedule that will not start names its blocking state at every width.
  const blocked = $derived(row.statusKey === 'active' && row.blockers.length > 0);
  const shownWord = $derived(blocked ? 'Needs attention' : row.statusWord);
  /** Everything the row says, for its tooltip: a column that runs out of room is cut. */
  function wholeRow(lastRunText: string): string {
    return [
      statusText,
      ...row.reasons.map((reason) => reason.text),
      phone ? (next?.text ?? (row.stoppedForChat ? row.next.text : '')) : '',
      phone ? row.phoneCadence : row.cadence,
      row.runs.join(', '),
      phone && !showLastRan ? '' : lastRunText,
    ]
      .filter((clause) => clause !== '')
      .join('. ');
  }
  const statusText = $derived(
    row.statusKey === 'missed' ? `${shownWord} ${row.missedCount}` : shownWord,
  );
</script>

<ScheduleLastFire
  scheduleId={row.id}
  lastFireAt={phone && !showLastRan ? undefined : row.lastFireAt}
  {waitingRunIds}
  {phone}
>
  {#snippet children(lastRunText, lastRun)}
    <!-- Two reasons side by side each end in a full stop, so they never read as one sentence. -->
    {#snippet reasons(stop: string)}
      {#each row.reasons as reason, index (index)}
        <span class="ib-schedule-fact ib-schedule-reason" data-tone={reason.tone}
          >{reason.text}{stop}</span
        >
      {/each}
    {/snippet}

    <!-- A phone says each fact on a line of its own, so no line ends in a stranded comma. -->
    {#snippet phoneFacts()}
      <span class="ib-schedule-facts" data-testid="schedule-line-three">
        {@render reasons('')}
        {#if next !== undefined && row.reasons.length === 0}
          <span
            class="ib-schedule-fact ib-schedule-next"
            data-tone={next.tone}
            data-testid="schedule-next">{next.text}</span
          >
        {:else if row.stoppedForChat}
          <!-- Its reason says what is wrong with its chat; this says what that means. -->
          <span class="ib-schedule-fact ib-schedule-next" data-testid="schedule-next"
            >{row.next.text}</span
          >
        {/if}
        {#if showLastRan}<span class="ib-schedule-fact">{@render lastRun()}</span>{/if}
      </span>
    {/snippet}

    {#snippet reasonLine()}
      <span class="ib-schedule-reasons" data-testid="schedule-reasons"
        >{@render reasons(row.reasons.length > 1 ? '.' : '')}</span
      >
    {/snippet}

    <!-- Line one's right edge is the desktop's: a phone says the next run on its third line. -->
    {#snippet nextTime()}
      <span class="ib-schedule-next" data-tone={row.next.tone} data-testid="schedule-next"
        >{row.next.text}</span
      >
    {/snippet}

    <StackedListItem
      href={router.href(scheduleDetailPath(row.id))}
      tooltip={row.title}
      metaTooltip={wholeRow(lastRunText)}
      {...phone ? { wrapMeta: true } : {}}
      {...phone
        ? { detail: phoneFacts }
        : { time: nextTime, ...(row.reasons.length > 0 ? { detail: reasonLine } : {}) }}
      data-schedule={row.id}
      data-kind={row.kind.kind}
      data-status={row.status}
      data-status-key={row.statusKey}
      data-status-word={shownWord}
    >
      {#snippet status()}<StatusDot
          word={shownWord}
          {...row.statusKey === 'missed' ? { qualifier: row.missedCount } : {}}
          size="sm"
        />{/snippet}
      {#snippet title()}{row.title}{/snippet}
      {#snippet meta()}
        {#if phone}
          {row.phoneCadence}
        {:else}
          <span class="ib-schedule-columns">
            <span class="ib-schedule-columns__cell" data-testid="schedule-cadence"
              >{row.cadence}</span
            >
            <span class="ib-schedule-columns__cell ib-schedule-columns__runs">
              {#each row.runs as part, index (index)}<span>{part}</span>{/each}
            </span>
            <span class="ib-schedule-columns__last">{@render lastRun()}</span>
          </span>
        {/if}
      {/snippet}
    </StackedListItem>
  {/snippet}
</ScheduleLastFire>
