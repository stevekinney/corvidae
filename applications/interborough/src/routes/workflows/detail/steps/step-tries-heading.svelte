<script lang="ts">
  /**
   * What the tries of one step share, said once above their rows: the step's number and name, how it
   * stands, when in the run each try ran, how many there were and how far apart, and why they failed
   * when they all failed alike. It opens nothing: each try under it does. The earliest of many tries
   * are folded away, and it has the button that shows them.
   */
  import { Button, StatusDot } from '@lostgradient/cinder';
  import type { WorkflowTimelineEntry } from '@lostgradient/weft';

  import { RUN_STEPS_COPY } from '~/src/application/copy/runs.ts';
  import { formatDuration } from '~/src/lib/format/index.ts';
  import type { WaterfallBar } from '@lostgradient/interborough-plugin/step-waterfall';
  import { stepName, stepStatus } from './step-presentation.ts';
  import StepTrack from './step-track.svelte';
  import { sharedReason, spanOfTries, waitsBetween } from './step-tries.ts';

  interface StepTriesHeadingProps {
    /** The tries whose rows are under this. */
    readonly group: readonly WorkflowTimelineEntry[];
    readonly title?: string | undefined;
    readonly number?: number | undefined;
    /** How many tries they are. */
    readonly count: number;
    /** The step's last try, which a filter can leave out of `group`: how the step stands. */
    readonly last: WorkflowTimelineEntry;
    /** Whether the run is still in the last try. */
    readonly open: boolean;
    readonly elapsed?: number | undefined;
    /** The finished pauses between the tries. */
    readonly waits: readonly WorkflowTimelineEntry[];
    readonly bars: ReadonlyMap<number, WaterfallBar>;
    /** How many earlier tries have no row now. */
    readonly hidden: number;
    readonly expanded: boolean;
    /** Shows or hides the earlier tries; none are ever hidden without it. */
    readonly onToggle?: (() => void) | undefined;
  }

  let {
    group,
    title,
    number,
    count,
    last,
    open,
    elapsed,
    waits,
    bars,
    hidden,
    expanded,
    onToggle,
  }: StepTriesHeadingProps = $props();

  const status = $derived(stepStatus(last.status, open));
  /** A step that has not failed keeps the reason its earlier tries did, said as past. */
  const reason = $derived.by(() => {
    const shared = sharedReason(group);
    return shared === undefined || last.status === 'failed' || last.status === 'timed-out'
      ? shared
      : RUN_STEPS_COPY.failedBefore(shared);
  });
  const span = $derived(spanOfTries(group, elapsed));
  const marks = $derived(
    group.flatMap((entry) => {
      const bar = bars.get(entry.step);
      return bar === undefined ? [] : [{ bar, status: entry.status }];
    }),
  );
  const label = $derived.by(() => {
    const [first] = marks;
    const final = marks.at(-1);
    return first === undefined || final === undefined
      ? RUN_STEPS_COPY.noStart
      : RUN_STEPS_COPY.triesLabel(
          formatDuration(first.bar.startedAfter),
          formatDuration(final.bar.startedAfter),
        );
  });
</script>

<div class="ib-step-tries" data-step-tries={number}>
  <span class="ib-step-tries__dot">
    <!-- hidden-label-allowed: every status but success is a word at the end of the same line -->
    <StatusDot status={status.dot} label={status.label} labelVisible={false} live={false} />
  </span>
  <div class="ib-step-tries__body">
    <p class="ib-step-tries__title">
      <span class="ib-step-tries__number">{number ?? ''}</span>
      <span class="ib-step-tries__name">{stepName(last, title).readable}</span>
      {#if last.status !== 'completed'}
        <!-- The dot already says it to a screen reader. -->
        <span class="ib-step-tries__word" data-tone={status.dot} aria-hidden="true">
          {status.label}
        </span>
      {/if}
    </p>
    <StepTrack {marks} {label} duration={span === undefined ? '' : formatDuration(span)} />
    <p class="ib-step-tries__words">{RUN_STEPS_COPY.triesApart(count, waitsBetween(waits))}</p>
    {#if reason !== undefined}
      <p class="ib-step-tries__words ib-step-tries__reason">{reason}</p>
    {/if}
    {#if onToggle !== undefined}
      <div class="ib-step-tries__more">
        <Button
          variant="link"
          size="sm"
          label={expanded
            ? RUN_STEPS_COPY.hideEarlierTries
            : RUN_STEPS_COPY.showEarlierTries(hidden)}
          aria-expanded={expanded}
          onclick={onToggle}
        />
      </div>
    {/if}
  </div>
</div>

<style>
  /* The insets, gap and type of the step rows around it, so its words start and end on theirs. */
  .ib-step-tries {
    display: flex;
    gap: var(--cinder-space-3);
    padding-block: var(--cinder-space-2) var(--cinder-space-1);
    padding-inline: var(--ib-step-row-inset, var(--cinder-space-2));
    /* The room the rows give their arrow, while they have one, so every track ends together. */
    padding-inline-end: calc(
      var(--ib-step-row-inset, var(--cinder-space-2)) + var(--ib-step-arrow)
    );
    font-size: var(--cinder-text-sm);
    line-height: var(--cinder-leading-normal);
  }

  .ib-step-tries__dot {
    display: flex;
    flex: none;
    align-items: center;
    block-size: 1lh;
  }

  .ib-step-tries__body {
    flex: 1;
    min-inline-size: 0;
  }

  .ib-step-tries__title,
  .ib-step-tries__words {
    margin: 0;
  }

  .ib-step-tries__title {
    display: flex;
    align-items: baseline;
    font-weight: var(--cinder-font-semibold);
  }

  .ib-step-tries__number {
    flex: none;
    inline-size: calc(var(--ib-step-number-digits, 0) * 1ch);
    margin-inline-end: min(var(--cinder-space-2), var(--ib-step-number-digits, 0) * 1ch);
    font-weight: 400;
    font-variant-numeric: tabular-nums;
    color: var(--cinder-text-muted);
    text-align: end;
  }

  .ib-step-tries__name {
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }

  .ib-step-tries__word {
    flex: none;
    margin-inline-start: auto;
    padding-inline-start: var(--cinder-space-3);
    font-size: var(--cinder-text-xs);
    font-weight: 600;
    color: var(--cinder-text-muted);
  }

  .ib-step-tries__word[data-tone='danger'] {
    color: var(--cinder-status-danger-text);
  }

  .ib-step-tries__words {
    margin-block-start: var(--cinder-space-1);
    font-size: var(--cinder-text-xs);
    font-variant-numeric: tabular-nums;
    color: var(--cinder-text-muted);
  }

  /* The button takes its line's height, which makes it tall enough to press. */
  .ib-step-tries__more {
    line-height: var(--cinder-space-6);
  }

  /* The open try has the whole reason. */
  .ib-step-tries__reason {
    display: -webkit-box;
    overflow: hidden;
    overflow-wrap: anywhere;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
  }
</style>
