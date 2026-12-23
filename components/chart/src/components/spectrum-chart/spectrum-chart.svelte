<script lang="ts" module>
  export type { SpectrumChartProps, SpectrumChartSchemaProps } from './spectrum-chart.types.ts';
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import {
    axisLabelStride,
    chartPaletteColor,
    createChartGeometry,
    createNiceTicks,
    dataTableClass,
    formatNumericValue,
    observeChartFontLoading,
    resolveChartTheme,
  } from '../../_internal/chart/chart-utilities.ts';
  import ChartDataTable from '../_internal/chart-data-table.svelte';
  import ChartState from '../_chart-state/chart-state.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { useResizeObserver } from '@lostgradient/foundation/utilities/use-resize-observer.svelte.ts';
  import type { SpectrumChartProps } from './spectrum-chart.types.ts';
  import './spectrum-chart.css';

  let {
    label,
    description,
    bins,
    height,
    loading = false,
    dataTableVisibility = 'screen-reader-only',
    dataTableCaption,
    theme,
    class: customClassName,
    empty,
    loadingContent,
    id,
    ...rest
  }: SpectrumChartProps = $props();

  const generatedId = $props.id();
  const rootId = $derived(id ?? generatedId);
  const descriptionId = $derived(description ? `${rootId}-description` : undefined);

  let measuredWidth = $state(400);
  // The plot loses about this much to the magnitude labels and padding, before they are measured.
  const ESTIMATED_AXIS_MARGIN = 56;
  const MINIMUM_DEFAULT_HEIGHT = 240;
  const MINIMUM_BAR_HEIGHT = 2;
  const MAXIMUM_DEFAULT_HEIGHT = 320;

  const observeResize = useResizeObserver((entries) => {
    const entry = entries[0];
    // Ignore zero-width measurements (hidden / display:none) so the last good
    // width is kept rather than collapsing the geometry.
    if (entry && entry.contentRect.width > 0) measuredWidth = entry.contentRect.width;
  });

  // Without a `height` the plot keeps a third of its width, between 240 and 320px, so a wide chart
  // is never a 9:1 strip of crushed bars and a narrow one is still tall enough to read.
  const resolvedHeight = $derived(
    height ??
      Math.min(
        MAXIMUM_DEFAULT_HEIGHT,
        Math.max(MINIMUM_DEFAULT_HEIGHT, Math.round(measuredWidth / 3)),
      ),
  );

  const isEmpty = $derived(bins.length === 0);
  const resolvedTheme = $derived(resolveChartTheme(theme));
  let rootElement = $state<HTMLElement>();
  let measureText = $state(false);
  let measurementVersion = $state(0);
  onMount(() => {
    measureText = true;
    return observeChartFontLoading(() => {
      measurementVersion += 1;
    });
  });

  // Spectrum magnitudes are linear non-negative. Coerce each bin's value to a
  // finite, non-negative number so a stray NaN/Infinity/negative can't break the
  // axis domain or invert bar geometry.
  function sanitizeMagnitude(value: number): number {
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  // Single-pass max over the sanitized magnitudes — NOT Math.max(...spread),
  // which can overflow the argument limit on a very large bin array.
  const maxValue = $derived.by(() => {
    let max = 0;
    for (const bin of bins) {
      const magnitude = sanitizeMagnitude(bin.value);
      if (magnitude > max) max = magnitude;
    }
    return max;
  });

  // Y-axis ticks on round numbers (0, 0.25, 0.5 …), and the axis runs up to the top tick rather
  // than stopping at the data's own maximum.
  const niceScale = $derived(
    maxValue <= 0
      ? { domain: [0, 1] as [number, number], ticks: [0] }
      : createNiceTicks([0, maxValue], 5),
  );
  const yTicks = $derived(niceScale.ticks);
  const axisMaximum = $derived(niceScale.domain[1]);

  // Feed the actual guide labels into the shared geometry calculator so long
  // numeric/frequency labels receive enough room without fixed margins.
  // The stride follows the measured width and the longest label, so '1.1 kHz 1.76 kHz' never
  // touches on a phone: labels thin out until each has clear space, and on a wide chart every bar
  // keeps its label rather than every second one.
  const xLabelStep = $derived(
    axisLabelStride(
      bins.map((bin) => bin.label),
      measuredWidth - ESTIMATED_AXIS_MARGIN,
    ),
  );
  const xTickLabels = $derived(
    bins.filter((_, index) => index % xLabelStep === 0).map((bin) => bin.label),
  );
  const yTickLabels = $derived(
    yTicks.map((tick, index) => formatNumericValue(tick, undefined, undefined, { index })),
  );
  const geometry = $derived(
    createChartGeometry(measuredWidth, resolvedHeight, {
      xTickLabels,
      yTickLabels,
      // Frequency labels are centred on bars inside the plot, so the bars run to the edge.
      endMargin: 16,
      measureText,
      measurementElement: rootElement,
      measurementVersion,
    }),
  );
  const plotWidth = $derived(geometry.plotWidth);
  const plotHeight = $derived(geometry.plotHeight);

  function scaleY(value: number): number {
    if (maxValue <= 0) return plotHeight;
    return plotHeight - (value / axisMaximum) * plotHeight;
  }

  const barWidth = $derived(bins.length > 0 ? plotWidth / bins.length : 0);

  type SpectrumBar = {
    x: number;
    y: number;
    barHeight: number;
    barWidth: number;
    label: string;
    value: number;
  };
  const spectrumBars = $derived.by((): SpectrumBar[] => {
    return bins.map((bin, index) => {
      const magnitude = sanitizeMagnitude(bin.value);
      // Scale against the axis's own top tick (with a zero guard) — NOT Math.max(maxValue, 1),
      // which would prevent data whose max is < 1 from ever reaching the top tick.
      // A bar with any value stays at least two pixels tall, so a small bin is not mistaken for a
      // missing one.
      const barHeight =
        maxValue > 0 && magnitude > 0
          ? Math.max(MINIMUM_BAR_HEIGHT, (magnitude / axisMaximum) * plotHeight)
          : 0;
      return {
        x: index * barWidth + 1,
        y: plotHeight - barHeight,
        barHeight,
        barWidth: Math.max(1, barWidth - 2),
        label: bin.label,
        value: magnitude,
      };
    });
  });

  // The labels that are drawn: every stride-th bin, plus the tallest bin and the last one. The bar
  // a spectrum is about must be named whatever the stride; a stepped label closer than a stride to
  // one of them gives way to it, so no two labels touch.
  const labelledBins = $derived.by(() => {
    const last = bins.length - 1;
    let peak = 0;
    bins.forEach((bin, index) => {
      if (sanitizeMagnitude(bin.value) > sanitizeMagnitude(bins[peak]?.value ?? 0)) peak = index;
    });
    const pinned = xLabelStep > 1 ? [peak, last] : [];
    const shown = new Set<number>(pinned);
    for (let index = 0; index <= last; index += xLabelStep) {
      if (pinned.every((pin) => pin === index || Math.abs(pin - index) >= xLabelStep)) {
        shown.add(index);
      }
    }
    return shown;
  });

  const hasDataTable = $derived(dataTableVisibility !== 'hidden');
</script>

<figure
  {...rest}
  {@attach observeResize}
  bind:this={rootElement}
  id={rootId}
  class={classNames('cinder-spectrum-chart', customClassName)}
  aria-label={label}
  aria-describedby={descriptionId}
  style:--_cinder-chart-foreground={resolvedTheme.foreground}
  style:--_cinder-chart-muted={resolvedTheme.muted}
  style:--_cinder-chart-grid={resolvedTheme.grid}
  style:--_cinder-chart-background={resolvedTheme.background}
  style:--_cinder-chart-series-color={chartPaletteColor(0, resolvedTheme.palette)}
>
  {#if description}
    <p id={descriptionId} class="cinder-spectrum-chart__description">{description}</p>
  {/if}
  <div
    class="cinder-spectrum-chart__viewport"
    style:height="{resolvedHeight}px"
    data-cinder-loading={loading || undefined}
  >
    {#if loading}
      <ChartState kind="loading" message="Loading…" content={loadingContent} />
    {:else if isEmpty}
      <ChartState kind="empty" message="No spectrum data" content={empty} />
    {/if}
    <svg
      role="img"
      viewBox={`0 0 ${measuredWidth} ${resolvedHeight}`}
      aria-hidden={loading || isEmpty ? 'true' : undefined}
      aria-labelledby={!loading && !isEmpty ? `${rootId}-svg-title` : undefined}
    >
      {#if !loading && !isEmpty}
        <title id="{rootId}-svg-title">{label}</title>
      {/if}
      <!-- Plot geometry only renders with data — otherwise the loading/empty
           overlay would have a stray baseline grid line and ticks drawn under it
           (yTicks falls back to [0] when there is no data). -->
      {#if !loading && !isEmpty}
        <g transform={`translate(${geometry.marginLeft}, ${geometry.marginTop})`}>
          <!-- Y-axis ticks -->
          {#each yTicks as tick, index (index)}
            <text
              class="cinder-spectrum-chart__tick-label"
              x={-6}
              y={scaleY(tick)}
              text-anchor="end"
              dominant-baseline="middle"
              fill={resolvedTheme.muted}
              >{formatNumericValue(tick, undefined, undefined, { index })}</text
            >
            <line
              class="cinder-spectrum-chart__grid-line"
              x1="0"
              x2={plotWidth}
              y1={scaleY(tick)}
              y2={scaleY(tick)}
              aria-hidden="true"
              stroke={resolvedTheme.grid}
            />
          {/each}
          <!-- Frequency bars -->
          {#each spectrumBars as bar, index (index)}
            <rect
              class="cinder-spectrum-chart__bar"
              x={bar.x}
              y={bar.y}
              width={bar.barWidth}
              height={bar.barHeight}
              aria-hidden="true"
              data-cinder-bin={bar.label}
              fill={chartPaletteColor(0, resolvedTheme.palette)}
            />
          {/each}
          <!-- X-axis frequency labels (sampled to avoid overlap) -->
          {#each spectrumBars as bar, index (index)}
            {#if labelledBins.has(index)}
              <text
                class="cinder-spectrum-chart__tick-label"
                x={bar.x + bar.barWidth / 2}
                y={plotHeight + 20}
                text-anchor="middle"
                dominant-baseline="auto">{bar.label}</text
              >
            {/if}
          {/each}
        </g>
      {/if}
    </svg>
  </div>
  {#if hasDataTable}
    <!-- Keyed by index, not label: frequency-bin labels are not guaranteed unique. -->
    <ChartDataTable
      caption={dataTableCaption ?? label}
      headers={['Frequency', 'Magnitude']}
      rows={spectrumBars.map((bar, index) => ({
        id: String(index),
        header: bar.label,
        cells: [formatNumericValue(bar.value, undefined, undefined, { index })],
      }))}
      visibilityClass={dataTableClass(dataTableVisibility)}
    />
  {/if}
</figure>
