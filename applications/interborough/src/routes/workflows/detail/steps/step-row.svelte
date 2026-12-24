<script lang="ts">
  /**
   * One step in the list: what it is called (its title in a workflow file, else its name in words
   * and in code), how long it took, and a waterfall bar that shows where in the run it ran. The bar
   * sits on a track as wide as the run, so the rows read as one chart. A step with no start time kept has a track and no bar.
   */
  import { SelectableRow, StatusDot, type ListDetailRowContext } from '@lostgradient/cinder';
  import type { WorkflowTimelineEntry } from '@lostgradient/weft';

  import { RUN_STEPS_COPY } from '~/src/application/copy/runs.ts';
  import { formatDuration } from '~/src/lib/format/index.ts';
  import { stepName, stepStatus } from './step-presentation.ts';
  import type { WaterfallBar } from '@lostgradient/interborough-plugin/step-waterfall';

  interface StepRowProps {
    readonly entry: WorkflowTimelineEntry;
    /** The step's title in the workflow file it belongs to, which is then its only name. */
    readonly title?: string | undefined;
    readonly bar: WaterfallBar | undefined;
    /** Whether the run is still in this step; false for a `running` entry it has left. */
    readonly open: boolean;
    readonly row: ListDetailRowContext;
  }

  let { entry, title: stepTitle, bar, open, row }: StepRowProps = $props();

  const name = $derived(stepName(entry, stepTitle));
  const status = $derived(stepStatus(entry.status, open));
  const duration = $derived(
    bar?.open === true
      ? RUN_STEPS_COPY.runningDuration
      : entry.duration === undefined
        ? undefined
        : formatDuration(entry.duration),
  );
  const barLabel = $derived(
    bar === undefined
      ? RUN_STEPS_COPY.noStart
      : RUN_STEPS_COPY.waterfallLabel(
          formatDuration(bar.startedAfter),
          entry.duration === undefined ? undefined : formatDuration(entry.duration),
        ),
  );
</script>

<SelectableRow
  selected={row.selected}
  selectedState="current"
  density="condensed"
  clampDescription={false}
  onclick={row.open}
  data-step-row={entry.step}
>
  {#snippet leading()}
    <span class="ib-step-row__status">
      <StatusDot status={status.dot} label={status.label} live={false} />
    </span>
  {/snippet}
  {#snippet title()}
    <span class="ib-step-row__name">{name.readable}</span>
  {/snippet}
  {#snippet description()}
    {#if name.raw !== undefined}
      <span class="ib-step-row__raw"
        >{#each name.raw.split(/(?<=[a-z\d])(?=[A-Z])|(?<=[_./:-])/) as part, index (index)}{#if index > 0}<wbr
            />{/if}{part}{/each}</span
      >
    {/if}
    <span class="ib-step-row__track" role="img" aria-label={barLabel} data-waterfall>
      {#if bar !== undefined}
        <span
          class="ib-step-row__bar"
          data-status={entry.status === 'running' && !open ? 'ended' : entry.status}
          data-open={bar.open ? '' : undefined}
          data-instant={bar.instant ? '' : undefined}
          style={`inset-inline-start: ${bar.offset}%; inline-size: ${bar.width}%`}
        ></span>
      {/if}
    </span>
  {/snippet}
  {#snippet meta()}
    {#if duration !== undefined}
      <span class="ib-step-row__duration">{duration}</span>
    {/if}
  {/snippet}
</SelectableRow>

<style>
  /* As wide as "Succeeded", so names and bars start on one line down the list. */
  .ib-step-row__status {
    display: inline-flex;
    min-inline-size: 5.75rem;
  }

  .ib-step-row__name,
  .ib-step-row__raw {
    display: block;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  /* A step its file gives no title is named by the whole question it asks: the row keeps three
   * lines of it, and the open step's heading has it all. */
  .ib-step-row__name {
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
  }

  .ib-step-row__raw {
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-2xs);
    color: var(--cinder-text-subtle);
  }

  .ib-step-row__track {
    position: relative;
    display: block;
    inline-size: 100%;
    block-size: var(--cinder-space-2);
    margin-block-start: var(--cinder-space-1);
    border-radius: var(--cinder-radius-sm);
    background: var(--cinder-surface-inset);
    overflow: hidden;
  }

  .ib-step-row__bar {
    position: absolute;
    inset-block: 0;
    border-radius: var(--cinder-radius-sm);
    background: var(--cinder-status-success-solid);
  }

  .ib-step-row__bar[data-status='failed'],
  .ib-step-row__bar[data-status='timed-out'] {
    background: var(--cinder-status-danger-solid);
  }

  .ib-step-row__bar[data-status='running'] {
    background: var(--cinder-accent-solid);
  }

  .ib-step-row__bar[data-status='cancelled'],
  .ib-step-row__bar[data-status='ended'] {
    background: var(--cinder-text-disabled);
  }

  /* A step still going has no end, so its bar fades out at the edge where it would end. */
  .ib-step-row__bar[data-open] {
    background: linear-gradient(to right, var(--cinder-accent-solid), transparent);
  }

  .ib-step-row__duration {
    font-size: var(--cinder-text-xs);
    color: var(--cinder-text-subtle);
    white-space: nowrap;
  }
</style>
