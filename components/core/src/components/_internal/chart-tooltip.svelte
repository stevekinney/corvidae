<script lang="ts">
  import { default as Popover } from '../popover/index.ts';
  import type { Snippet } from 'svelte';

  import type { ChartGeometry, ChartTarget } from '../chart.types.ts';

  let {
    id,
    target,
    geometry,
    content,
    placement,
  }: {
    id: string;
    target?: ChartTarget | undefined;
    geometry: ChartGeometry;
    content?: boolean | Snippet<[ChartTarget]> | undefined;
    /**
     * Where the readout opens relative to its point. Left unset it opens above the point, aligned
     * to the plot's start or end edge when the point is within half a readout of that edge, so the
     * card never spills over the axis labels that sit outside the plot.
     */
    placement?: 'top' | 'bottom' | undefined;
  } = $props();

  // Half the readout's usual width, in pixels: a point closer to a plot edge than this would have
  // a centred readout reach past the edge and cover the axis beside it.
  const EDGE_ALLOWANCE = 128;
  const resolvedPlacement = $derived.by(() => {
    const side = placement ?? 'top';
    const x = target?.x;
    if (x === undefined || geometry.plotWidth <= 0) return side;
    if (x < EDGE_ALLOWANCE) return `${side}-start` as const;
    if (x > geometry.plotWidth - EDGE_ALLOWANCE) return `${side}-end` as const;
    return side;
  });

  let anchorElement = $state<HTMLSpanElement | null>(null);
  const outsideClickIgnoreRefs = [() => anchorElement?.ownerDocument.body ?? null];
  const customContent = $derived(typeof content === 'function' ? content : undefined);
  const open = $derived(Boolean(anchorElement && target && content));
</script>

<span
  bind:this={anchorElement}
  class="cinder-chart-tooltip-anchor"
  aria-hidden="true"
  style:left={`${geometry.marginLeft + (target?.x ?? 0)}px`}
  style:top={`${geometry.marginTop + (target?.y ?? 0)}px`}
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
>
  {#snippet children()}
    {#if target}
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
