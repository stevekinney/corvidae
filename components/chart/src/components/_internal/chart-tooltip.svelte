<script lang="ts">
  import { default as Popover } from '@lostgradient/popover/components/popover/index.ts';
  import type { Snippet } from 'svelte';

  import type { ChartGeometry, ChartScrubReadout, ChartTarget } from '../chart.types.ts';
  import './chart-tooltip.css';

  let {
    id,
    target,
    geometry,
    content,
    placement,
    targets,
    readout,
    pointerPassesThrough = false,
    keepClearHeight,
  }: {
    id: string;
    target?: ChartTarget | undefined;
    geometry: ChartGeometry;
    content?: boolean | Snippet<[ChartTarget]> | Snippet<[ChartScrubReadout]> | undefined;
    /**
     * Where the readout opens relative to its point. Left unset it opens above the point. Near a
     * plot edge it moves beside the point, on the plot side, so the card never spills over the
     * axis labels that sit outside the plot.
     */
    placement?: 'top' | 'bottom' | 'left' | 'right' | undefined;
    /**
     * Every point of the chart. When given, the readout lines up with the side of its point the
     * series is not on, so the card does not hide the line running into and out of the point.
     */
    targets?: readonly ChartTarget[] | undefined;
    /**
     * Every series at one x, in `scrub` mode, in place of `target`. The card opens beside the
     * crosshair at `x`, toward the wider side of the plot.
     */
    readout?: (ChartScrubReadout & { x: number }) | undefined;
    /**
     * The pointer goes through the card to the plot under it. For plots whose marks are close
     * enough that the card, as it opens, can cover the pointer and close itself.
     */
    pointerPassesThrough?: boolean;
    /**
     * The height in pixels of a mark that starts at the point. When given, the card opens only
     * above or below the whole mark, never beside its point, so it does not cover it.
     */
    keepClearHeight?: number | undefined;
  } = $props();

  // Half the readout's usual width, in pixels: a point closer to a plot edge than this would have
  // a centred readout reach past the edge and cover the axis beside it.
  const EDGE_ALLOWANCE = 128;

  // Which way the series runs through the active point: `rising` when the next point (or, at the
  // last point, the previous one) is higher on screen, `falling` when it is lower.
  const trend = $derived.by(() => {
    if (!target || !targets) return undefined;
    const same = targets.filter((candidate) => candidate.seriesId === target.seriesId);
    const index = same.findIndex((candidate) => candidate.id === target.id);
    if (index < 0 || same.length < 2) return undefined;
    const next = same[index + 1];
    const delta = next ? next.y - target.y : target.y - (same[index - 1]?.y ?? target.y);
    if (delta === 0) return undefined;
    return delta < 0 ? ('rising' as const) : ('falling' as const);
  });

  const resolvedPlacement = $derived.by(() => {
    if (readout) return readout.x < geometry.plotWidth / 2 ? 'right' : 'left';
    const side = placement ?? 'top';
    const x = target?.x;
    if (x === undefined || geometry.plotWidth <= 0 || keepClearHeight !== undefined) return side;
    const nearStart = x < EDGE_ALLOWANCE;
    const nearEnd = x > geometry.plotWidth - EDGE_ALLOWANCE;
    if (nearStart || nearEnd) {
      const atStart = nearStart && (!nearEnd || x <= geometry.plotWidth - x);
      // Beside the point, on the plot side, lined up so the series runs away from the card.
      if (atStart) {
        return trend === 'rising'
          ? ('right-start' as const)
          : trend === 'falling'
            ? ('right-end' as const)
            : ('right' as const);
      }
      return trend === 'rising'
        ? ('left-end' as const)
        : trend === 'falling'
          ? ('left-start' as const)
          : ('left' as const);
    }
    if (side === 'top' || side === 'bottom') {
      if (trend === 'rising') return `${side}-end` as const;
      if (trend === 'falling') return `${side}-start` as const;
    }
    return side;
  });

  // The readout stands beside the crosshair, so it can be only as wide as that side of the chart,
  // less the popover's offset, padding and a gap at the screen edge.
  const READOUT_CHROME = 40;
  const readoutWidth = $derived.by(() => {
    if (!readout || geometry.plotWidth <= 0) return undefined;
    const room =
      resolvedPlacement === 'right'
        ? geometry.plotWidth - readout.x + geometry.marginRight
        : geometry.marginLeft + readout.x;
    return `min(16rem, ${Math.max(0, room - READOUT_CHROME)}px)`;
  });

  let anchorElement = $state<HTMLSpanElement | null>(null);
  const outsideClickIgnoreRefs = [() => anchorElement?.ownerDocument.body ?? null];
  // The chart's `interactionMode` decides which of the two snippet shapes it was given.
  const customContent = $derived(
    typeof content === 'function' ? (content as Snippet<[ChartTarget]>) : undefined,
  );
  const readoutContent = $derived(
    typeof content === 'function' ? (content as Snippet<[ChartScrubReadout]>) : undefined,
  );
  const open = $derived(Boolean(anchorElement && (target || readout) && content));
  const anchorX = $derived(readout?.x ?? target?.x ?? 0);
  const anchorY = $derived(readout ? geometry.plotHeight / 2 : (target?.y ?? 0));
</script>

<span
  bind:this={anchorElement}
  class="cinder-chart-tooltip-anchor"
  aria-hidden="true"
  style:left={`${geometry.marginLeft + anchorX}px`}
  style:top={`${geometry.marginTop + anchorY}px`}
  style:height={keepClearHeight === undefined ? undefined : `${keepClearHeight}px`}
></span>

<!-- This non-interactive tooltip stays controlled by the chart's active target. -->
<Popover
  id={`${id}-popover`}
  {open}
  triggerRef={anchorElement}
  placement={resolvedPlacement}
  sheetBelow={false}
  arrowVisible
  role="group"
  focusManagement="preserve"
  {outsideClickIgnoreRefs}
  wireTriggerAria={false}
  closeOnEscape={false}
  widthMode="content"
  {...readout || pointerPassesThrough
    ? { class: 'cinder-chart-tooltip__pass-through-popover' }
    : {}}
>
  {#snippet children()}
    {#if readout}
      <div {id} role="tooltip" class="cinder-chart-tooltip" style:max-inline-size={readoutWidth}>
        {#if readoutContent}
          {@render readoutContent({ xLabel: readout.xLabel, entries: readout.entries })}
        {:else}
          <strong>{readout.xLabel}</strong>
          {#each readout.entries as entry (entry.seriesId)}
            <span class="cinder-chart-tooltip__entry" data-cinder-series={entry.seriesId}>
              <i
                class="cinder-chart-tooltip__swatch"
                style:background={entry.color}
                aria-hidden="true"
              ></i><em
                >{entry.label}:
                <b>{entry.valueText}</b></em
              >
            </span>
          {/each}
        {/if}
      </div>
    {:else if target}
      <div {id} role="tooltip" class="cinder-chart-tooltip">
        {#if customContent}
          {@render customContent(target)}
        {:else}
          <strong>{target.seriesLabel}</strong>
          <span>{target.xLabel}: {target.valueLabel}</span>
        {/if}
      </div>
    {/if}
  {/snippet}
</Popover>
