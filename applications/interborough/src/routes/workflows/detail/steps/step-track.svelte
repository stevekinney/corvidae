<script lang="ts">
  /**
   * A step's place in the run: a mark for each time it ran, on a track as wide as the run, with how
   * long it took. Every row's track is as long as the next, so the list reads as one chart. A step
   * with no start time kept has a track and no mark.
   */
  import type { WorkflowTimelineStatus } from '@lostgradient/weft';
  import type { WaterfallBar } from '@lostgradient/interborough-plugin/step-waterfall';

  interface StepTrackProps {
    readonly marks: readonly {
      readonly bar: WaterfallBar;
      readonly status: WorkflowTimelineStatus;
    }[];
    /** What the track says to a screen reader. */
    readonly label: string;
    /** How long it took, in words. */
    readonly duration: string;
  }

  /** How far into the track, in percent, a bar still starts at its edge: a thinner sliver before it reads as a fault. */
  const EDGE = 3;

  let { marks, label, duration }: StepTrackProps = $props();
</script>

<span class="ib-step-row__time">
  <span class="ib-step-row__track" role="img" aria-label={label} data-waterfall>
    {#each marks as { bar, status }, position (position)}
      {@const start = bar.offset < EDGE ? 0 : bar.offset}
      <span
        class="ib-step-row__bar"
        data-status={status}
        data-open={bar.open ? '' : undefined}
        data-instant={bar.instant ? '' : undefined}
        style={`--start: ${start}%; inline-size: ${bar.width + bar.offset - start}%`}
      ></span>
    {/each}
  </span>
  <span class="ib-step-row__duration">{duration}</span>
</span>

<style>
  .ib-step-row__time {
    margin-block-start: var(--cinder-space-1);
    font-size: var(--cinder-text-xs);
    color: var(--cinder-text-muted);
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
