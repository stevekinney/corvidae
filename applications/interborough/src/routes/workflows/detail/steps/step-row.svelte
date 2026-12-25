<script lang="ts">
  /**
   * One step in the list: what it is called, and under it a waterfall bar that shows where in the run
   * it ran, with how long it took. The name has the row's whole width: a dot stands for success, and
   * only a step that did anything else says so in a word at the row's end. The name in code is the
   * open step's to show. The bar sits on a track as wide as the run, so the rows read as one chart. A
   * step with no start time kept has a track and no bar, and one whose ending the engine did not
   * record says that in the bar's place.
   */
  import {
    SelectableRow,
    StatusDot,
    VisuallyHidden,
    type ListDetailRowContext,
  } from '@lostgradient/cinder';
  import type { WorkflowTimelineEntry } from '@lostgradient/weft';

  import { RUN_STEPS_COPY } from '~/src/application/copy/runs.ts';
  import { formatDuration } from '~/src/lib/format/index.ts';
  import { stepName, stepStatus } from './step-presentation.ts';
  import type { WaterfallBar } from '@lostgradient/interborough-plugin/step-waterfall';

  interface StepRowPause {
    readonly entry: WorkflowTimelineEntry;
    /** Whether the run is still in the pause. */
    readonly open: boolean;
    /** How long a pause still going has taken, in milliseconds. */
    readonly elapsed: number | undefined;
  }

  interface StepRowProps {
    readonly entry: WorkflowTimelineEntry;
    /** The step's title in the workflow file it belongs to, which is then its only name. */
    readonly title?: string | undefined;
    /** Which step it is, counted from one; a pause between tries is none. */
    readonly number?: number | undefined;
    /** Which try of the step it is, from the second on. */
    readonly tryNumber?: number | undefined;
    /** Whether the row above is an earlier try of this step, so this one is called by its try alone. */
    readonly namedAbove?: boolean | undefined;
    readonly bar: WaterfallBar | undefined;
    /** Whether the run is still in this step; false for a `running` entry it has left. */
    readonly open: boolean;
    /** How long a step still going has taken, in milliseconds. */
    readonly elapsed?: number | undefined;
    /** The pause the engine took after this try failed, before the next one. */
    readonly pause?: StepRowPause | undefined;
    readonly row: ListDetailRowContext;
  }

  /** How far into the track, in percent, a bar still starts at its edge: a thinner sliver before it reads as a fault. */
  const EDGE = 3;

  let {
    entry,
    title: stepTitle,
    number,
    tryNumber,
    namedAbove = false,
    bar,
    open,
    elapsed,
    pause,
    row,
  }: StepRowProps = $props();

  const name = $derived(stepName(entry, stepTitle));
  const status = $derived(stepStatus(entry.status, open));
  const endingUnrecorded = $derived(entry.status === 'running' && !open);
  const length = $derived(elapsed ?? entry.duration);
  const barStart = $derived(bar === undefined || bar.offset < EDGE ? 0 : bar.offset);
  const pauseWords = $derived.by((): string | undefined => {
    if (pause === undefined) return undefined;
    const spent = pause.open ? pause.elapsed : pause.entry.duration;
    const duration = spent === undefined ? undefined : formatDuration(spent);
    if (pause.open) return RUN_STEPS_COPY.waiting(duration);
    return pause.entry.status === 'completed'
      ? RUN_STEPS_COPY.waited(duration)
      : RUN_STEPS_COPY.stoppedWaiting;
  });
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
  selectedIndicator="tint"
  density="condensed"
  clampDescription={false}
  opensDetail
  onclick={row.open}
  data-step-row={entry.step}
>
  {#snippet leading()}
    <!-- hidden-label-allowed: every step but one that succeeded says its status at the row's end -->
    <StatusDot status={status.dot} label={status.label} labelVisible={false} live={false} />
  {/snippet}
  {#snippet title()}
    <span class="ib-step-row__title">
      <span class="ib-step-row__number">{number ?? ''}</span>
      {#if namedAbove && tryNumber !== undefined}
        <VisuallyHidden>{name.readable}</VisuallyHidden>
        <span class="ib-step-row__name">{RUN_STEPS_COPY.tryNumber(tryNumber)}</span>
      {:else}
        <span class="ib-step-row__name">{name.readable}</span>
        {#if tryNumber !== undefined}
          <span class="ib-step-row__try">{RUN_STEPS_COPY.tryNumber(tryNumber)}</span>
        {/if}
      {/if}
      {#if entry.status !== 'completed' && !endingUnrecorded}
        <!-- The dot already says it to a screen reader. -->
        <span class="ib-step-row__word" data-tone={status.dot} aria-hidden="true">
          {status.label}
        </span>
      {/if}
    </span>
  {/snippet}
  {#snippet description()}
    {#if endingUnrecorded}
      <span class="ib-step-row__none">{RUN_STEPS_COPY.endingUnrecorded}</span>
    {:else}
      <span class="ib-step-row__time">
        <span class="ib-step-row__track" role="img" aria-label={barLabel} data-waterfall>
          {#if bar !== undefined}
            <span
              class="ib-step-row__bar"
              data-status={entry.status}
              data-open={bar.open ? '' : undefined}
              data-instant={bar.instant ? '' : undefined}
              style={`--start: ${barStart}%; inline-size: ${bar.width + bar.offset - barStart}%`}
            ></span>
          {/if}
        </span>
        <span class="ib-step-row__duration">
          {length === undefined ? '' : formatDuration(length)}
        </span>
      </span>
    {/if}
  {/snippet}
</SelectableRow>
{#if pauseWords !== undefined}
  <!-- No dot, number or arrow: a pause is not a step, and has nothing to open. -->
  <p class="ib-step-row__pause">{pauseWords}</p>
{/if}

<style>
  .ib-step-row__title {
    display: flex;
    align-items: baseline;
  }

  /* As wide as the list's longest number, so the names share an edge; a row without one keeps the
   * space, and a list with none has no column. */
  .ib-step-row__number {
    flex: none;
    inline-size: calc(var(--ib-step-number-digits, 0) * 1ch);
    margin-inline-end: min(var(--cinder-space-2), var(--ib-step-number-digits, 0) * 1ch);
    font-weight: 400;
    font-variant-numeric: tabular-nums;
    color: var(--cinder-text-muted);
    text-align: end;
  }

  /* A step its file gives no title is named by the whole question it asks: the row keeps three
   * lines of it, and the open step's heading has it all. */
  .ib-step-row__name {
    display: -webkit-box;
    min-width: 0;
    overflow: hidden;
    overflow-wrap: anywhere;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
  }

  .ib-step-row__try {
    flex: none;
    margin-inline-start: var(--cinder-space-2);
    font-size: var(--cinder-text-xs);
    font-weight: 400;
    color: var(--cinder-text-muted);
  }

  .ib-step-row__word {
    flex: none;
    margin-inline-start: auto;
    padding-inline-start: var(--cinder-space-3);
    font-size: var(--cinder-text-xs);
    font-weight: 600;
    color: var(--cinder-text-muted);
  }

  .ib-step-row__word[data-tone='danger'] {
    color: var(--cinder-status-danger-text);
  }

  /* On the edge the bar above it starts at: past the row's padding, its dot (as wide as the gap) and
   * the gap. */
  .ib-step-row__pause {
    margin: 0;
    padding-block: var(--cinder-space-1) var(--cinder-space-2);
    padding-inline-start: calc(
      var(--ib-step-row-inset, var(--cinder-space-2)) + var(--cinder-space-3) +
        var(--cinder-space-3)
    );
    font-size: var(--cinder-text-xs);
    font-variant-numeric: tabular-nums;
    color: var(--cinder-text-muted);
  }

  .ib-step-row__time,
  .ib-step-row__none {
    margin-block-start: var(--cinder-space-1);
    font-size: var(--cinder-text-xs);
    color: var(--cinder-text-muted);
  }

  .ib-step-row__none {
    display: block;
  }

  .ib-step-row__time {
    display: flex;
    align-items: center;
    gap: var(--cinder-space-3);
    min-block-size: 1lh;
  }

  .ib-step-row__track {
    position: relative;
    flex: 1;
    block-size: var(--cinder-space-1-5);
    border-radius: var(--cinder-radius-sm);
    /* Faint, and see-through, so it is as faint on the open step's row as on any other. */
    background: color-mix(in oklab, var(--cinder-fill-track) 35%, transparent);
    overflow: hidden;
  }

  /* The shortest step is still a mark as wide as it is tall, wherever in the run it falls. */
  .ib-step-row__bar {
    position: absolute;
    inset-block: 0;
    inset-inline-start: min(var(--start), 100% - var(--cinder-space-1-5));
    min-inline-size: var(--cinder-space-1-5);
    border-radius: var(--cinder-radius-sm);
    background: var(--cinder-status-success-solid);
  }

  .ib-step-row__bar[data-status='failed'],
  .ib-step-row__bar[data-status='timed-out'] {
    background: var(--cinder-status-danger-solid);
  }

  .ib-step-row__bar[data-status='cancelled'] {
    background: var(--cinder-text-disabled);
  }

  /* A step still going has no end, so its bar fades out at the edge where it would end. */
  .ib-step-row__bar[data-open] {
    background: linear-gradient(to right, var(--cinder-accent-solid), transparent);
  }

  /* One width down the list, so every track is as long as the next and the bars share a scale. */
  .ib-step-row__duration {
    flex: none;
    min-inline-size: 3.5rem;
    text-align: end;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
</style>
