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
  import StepTrack from './step-track.svelte';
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
    /**
     * How the step stands, when this try is under a heading that says so and what the step's tries
     * share (`step-tries-heading.svelte`): the row is then its try, how long it took, and a word only
     * when the try stands otherwise than the step.
     */
    readonly grouped?: WorkflowTimelineEntry['status'] | undefined;
    readonly bar: WaterfallBar | undefined;
    /** Whether the run is still in this step; false for a `running` entry it has left. */
    readonly open: boolean;
    /** How long a step still going has taken, in milliseconds. */
    readonly elapsed?: number | undefined;
    /** The pause the engine took after this try failed, before the next one. */
    readonly pause?: StepRowPause | undefined;
    readonly row: ListDetailRowContext;
  }

  let {
    entry,
    title: stepTitle,
    number,
    tryNumber,
    grouped,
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

{#snippet track()}
  {#if endingUnrecorded}
    <span class="ib-step-row__none">{RUN_STEPS_COPY.endingUnrecorded}</span>
  {:else}
    <StepTrack
      marks={bar === undefined ? [] : [{ bar, status: entry.status }]}
      label={barLabel}
      duration={length === undefined ? '' : formatDuration(length)}
    />
  {/if}
{/snippet}

<!-- A try under a heading has no second line: the heading's bar shows when it ran. -->
<SelectableRow
  selected={row.selected}
  selectedState="current"
  selectedIndicator="tint"
  density="condensed"
  clampDescription={false}
  opensDetail
  {...grouped === undefined ? { description: track } : {}}
  onclick={row.open}
  data-step-row={entry.step}
>
  {#snippet leading()}
    <span class="ib-step-row__dot" data-grouped={grouped === undefined ? undefined : ''}>
      <!-- hidden-label-allowed: a word says every status but success, on this row or its heading -->
      <StatusDot status={status.dot} label={status.label} labelVisible={false} live={false} />
    </span>
  {/snippet}
  {#snippet title()}
    <span class="ib-step-row__title">
      {#if grouped !== undefined}
        <VisuallyHidden>{name.readable}</VisuallyHidden>
        <span class="ib-step-row__attempt">{RUN_STEPS_COPY.tryNumber(tryNumber ?? 1)}</span>
        {#if entry.status !== grouped}
          <!-- The dot already says it to a screen reader. -->
          <span class="ib-step-row__try" aria-hidden="true">{status.label}</span>
        {/if}
        <span class="ib-step-row__took">
          {length === undefined ? '' : formatDuration(length)}
        </span>
      {:else}
        <span class="ib-step-row__number">{number ?? ''}</span>
        <span class="ib-step-row__name">{name.readable}</span>
        {#if tryNumber !== undefined}
          <span class="ib-step-row__try">{RUN_STEPS_COPY.tryNumber(tryNumber)}</span>
        {/if}
      {/if}
      {#if grouped === undefined && entry.status !== 'completed' && !endingUnrecorded}
        <!-- The dot already says it to a screen reader. -->
        <span class="ib-step-row__word" data-tone={status.dot} aria-hidden="true">
          {status.label}
        </span>
      {/if}
    </span>
  {/snippet}
</SelectableRow>
{#if pauseWords !== undefined}
  <!-- No dot, number or arrow: a pause is not a step, and has nothing to open. -->
  <p class="ib-step-row__pause" data-grouped={grouped === undefined ? undefined : ''}>
    {pauseWords}
  </p>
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

  .ib-step-row__dot {
    display: inline-flex;
  }

  /* A try belongs to the step over it: its dot starts where that step's words do. */
  .ib-step-row__dot[data-grouped] {
    padding-inline-start: calc(var(--cinder-space-3) * 2);
  }

  /* A try's own row: its number, and its time under the others' times. */
  .ib-step-row__attempt,
  .ib-step-row__took {
    flex: none;
    font-weight: 400;
    font-variant-numeric: tabular-nums;
  }

  .ib-step-row__took {
    margin-inline-start: auto;
    font-size: var(--cinder-text-xs);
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

  .ib-step-row__pause[data-grouped] {
    margin-inline-start: calc(var(--cinder-space-3) * 2);
  }

  .ib-step-row__none {
    display: block;
    margin-block-start: var(--cinder-space-1);
    font-size: var(--cinder-text-xs);
    color: var(--cinder-text-muted);
  }
</style>
