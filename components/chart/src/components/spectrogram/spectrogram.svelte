<script lang="ts" module>
  export type {
    SpectrogramFrame,
    SpectrogramProps,
    SpectrogramSchemaProps,
  } from './spectrogram.types.ts';
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import {
    axisLabelStride,
    createChartGeometry,
    dataTableClass,
    observeChartFontLoading,
    resolveChartTheme,
  } from '../../_internal/chart/chart-utilities.ts';
  import {
    heatmapCellFill,
    heatmapDomainOfRows,
    heatmapRamp,
    toFiniteOrNull,
  } from '../../_internal/chart/heatmap-utilities.ts';
  import ChartState from '../_chart-state/chart-state.svelte';
  import TableBody from '@lostgradient/table/components/table-body/table-body.svelte';
  import TableCell from '@lostgradient/table/components/table-cell/table-cell.svelte';
  import TableHeaderCell from '@lostgradient/table/components/table-header-cell/table-header-cell.svelte';
  import TableHeader from '@lostgradient/table/components/table-header/table-header.svelte';
  import TableRow from '@lostgradient/table/components/table-row/table-row.svelte';
  import TableRoot from '@lostgradient/table/components/table/table.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { useResizeObserver } from '@lostgradient/foundation/utilities/use-resize-observer.svelte.ts';
  import type { SpectrogramProps } from './spectrogram.types.ts';
  import './spectrogram.css';

  let {
    label,
    description,
    frames,
    frequencyLabels,
    height,
    legend = true,
    loading = false,
    dataTableVisibility = 'screen-reader-only',
    theme,
    dataTableCaption,
    class: customClassName,
    empty,
    loadingContent,
    id,
    ...rest
  }: SpectrogramProps = $props();

  const generatedId = $props.id();
  const rootId = $derived(id ?? generatedId);
  const descriptionId = $derived(description ? `${rootId}-description` : undefined);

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

  let measuredWidth = $state(400);
  // The plot loses about this much to the frequency labels and padding, before they are measured.
  const ESTIMATED_AXIS_MARGIN = 56;
  // Without a `height` the heatmap keeps about a third of its width, between 200 and 360px, so a
  // wide one is not a thin strip.
  const resolvedHeight = $derived(
    height ?? Math.min(360, Math.max(200, Math.round(measuredWidth / 3))),
  );

  const observeResize = useResizeObserver((entries) => {
    const entry = entries[0];
    // Ignore zero-width measurements (hidden / display:none) so the last good
    // width is kept rather than collapsing the geometry.
    if (entry && entry.contentRect.width > 0) measuredWidth = entry.contentRect.width;
  });

  // Frequency-bin count is the MAX across frames so ragged input renders a full
  // rectangular grid: shorter frames leave explicit missing cells rather than
  // overflowing the plot or silently dropping rows.
  const binCount = $derived(frames.reduce((max, frame) => Math.max(max, frame.bins.length), 0));

  // A frame with zero bins contributes no usable data; the chart is "empty" when
  // there are no frames OR no frequency bins anywhere.
  const isEmpty = $derived(frames.length === 0 || binCount === 0);

  // Read a frame's bin as a finite value or null (missing). Non-finite values
  // (NaN/Infinity) and out-of-range indices (ragged frames) are missing.
  function binValueAt(frameIndex: number, binIndex: number): number | null {
    return toFiniteOrNull(frames[frameIndex]?.bins[binIndex]);
  }

  // Sampled plot cells cover a rectangular bucket of source cells. Aggregate
  // with a maximum so a narrow transient is not lost merely because it is not
  // the bucket's first frame/bin. Each source cell is visited at most once
  // across the rendered buckets, keeping this O(original frame × bin) work.
  function plotBucketValue(
    frameIndex: number,
    frameSpan: number,
    binIndex: number,
    binSpan: number,
  ): number | null {
    let maximum: number | null = null;
    for (let frameOffset = 0; frameOffset < frameSpan; frameOffset += 1) {
      const frame = frames[frameIndex + frameOffset];
      if (!frame) continue;
      for (let binOffset = 0; binOffset < binSpan; binOffset += 1) {
        const value = toFiniteOrNull(frame.bins[binIndex + binOffset]);
        if (value !== null && (maximum === null || value > maximum)) maximum = value;
      }
    }
    return maximum;
  }

  // Global color domain over the finite values only (shared with MatrixChart).
  // Computed in a single nested pass over the frames so a large frames × bins
  // grid never materializes a full flattened copy of every bin.
  const domain = $derived(heatmapDomainOfRows(frames.map((frame) => frame.bins)));

  // Cinder's shared ramp tokens, the same as MatrixChart's, unless the page passes its own palette.
  const ramp = $derived(heatmapRamp(theme?.palette, theme?.background));

  function cellFill(value: number | null): string {
    return heatmapCellFill(value, domain, 'sequential', ramp);
  }

  // Convert a bin index to a y-coordinate. Frequency increases UPWARD (the audio
  // convention): bin 0 (lowest frequency) sits at the BOTTOM of the plot.
  function binY(binIndex: number): number {
    return plotHeight - (binIndex + 1) * cellHeight;
  }

  // Frequency axis labels, one per bin index. A PARTIAL `frequencyLabels` is
  // honoured per-index — a provided label is used where present, and bins beyond
  // its length fall back to the numeric index (rather than discarding all of the
  // provided labels just because later/ragged frames added extra bins).
  const yLabels = $derived.by(() =>
    Array.from({ length: binCount }, (_, index) => frequencyLabels?.[index] ?? String(index)),
  );

  // Measure exactly the labels rendered by the sampled axes so hidden labels
  // cannot reserve guide space that the SVG never uses.
  const maxYLabels = 8;
  const yLabelStep = $derived(Math.max(1, Math.ceil(binCount / maxYLabels)));
  const renderedYLabels = $derived(yLabels.filter((_, index) => index % yLabelStep === 0));
  const maxXLabels = 10;
  // The stride also follows the measured width and the longest label, so '0 ms20 ms40 ms' never
  // prints edge to edge on a phone: the labels thin out until each has clear space.
  const xLabelStep = $derived(
    Math.max(
      1,
      Math.ceil(frames.length / maxXLabels),
      axisLabelStride(
        frames.map((frame) => frame.label),
        measuredWidth - ESTIMATED_AXIS_MARGIN,
      ),
    ),
  );
  const renderedXLabels = $derived(
    frames.filter((_, index) => index % xLabelStep === 0).map((frame) => frame.label),
  );

  const geometry = $derived(
    createChartGeometry(measuredWidth, resolvedHeight, {
      xTickLabels: renderedXLabels,
      yTickLabels: renderedYLabels,
      // Time labels are centred on cells inside the plot, so the heatmap runs to the edge.
      endMargin: 16,
      measureText,
      measurementElement: rootElement,
      measurementVersion,
    }),
  );
  const { plotWidth, plotHeight, marginTop, marginLeft } = $derived(geometry);

  // Cell dimensions
  const cellWidth = $derived(frames.length > 0 ? plotWidth / frames.length : 0);
  const cellHeight = $derived(binCount > 0 ? plotHeight / binCount : 0);

  const hasDataTable = $derived(dataTableVisibility !== 'hidden');

  // The primary SVG plot renders one <rect> per frame-per-bin with no cap,
  // unlike the accessible data table below (already capped/sampled to
  // 10x10). A realistic STFT feed (a few hundred frames x 256 bins) can
  // produce tens of thousands of DOM nodes. Sample the plot the same way,
  // sized for visual density rather than the table's 10x10 accessibility
  // limit: 200 x 128 keeps the worst case at 25,600 <rect> elements while
  // maximum aggregation preserves narrow transients inside every bucket.
  const maxPlotFrames = 200;
  const maxPlotBins = 128;
  const plotFrameStep = $derived(Math.max(1, Math.ceil(frames.length / maxPlotFrames)));
  const plotBinStep = $derived(Math.max(1, Math.ceil(binCount / maxPlotBins)));
  const plotFrames = $derived.by(() =>
    Array.from(
      { length: Math.min(maxPlotFrames, Math.ceil(frames.length / plotFrameStep)) },
      (_, bucketIndex) => {
        const frameIndex = bucketIndex * plotFrameStep;
        return {
          frameIndex,
          span: Math.min(plotFrameStep, frames.length - frameIndex),
        };
      },
    ),
  );
  const plotBins = $derived.by(() =>
    Array.from(
      { length: Math.min(maxPlotBins, Math.ceil(binCount / plotBinStep)) },
      (_, bucketIndex) => {
        const binIndex = bucketIndex * plotBinStep;
        return {
          binIndex,
          span: Math.min(plotBinStep, binCount - binIndex),
        };
      },
    ),
  );

  // Table rows: each frame is a column; rows are frequency bins.
  // For accessibility, sample every-Nth frame and bin so the full range is represented
  // rather than silently truncating to first-N.
  const maxTableBins = 10;
  // A visible table keeps only as many frame columns as fit its box, so no column is cut off
  // mid-glyph behind a scroll; the visible note under the table says how many were sampled. The
  // estimate is deliberately pessimistic (the frequency column is the widest, a "Frequency bin"
  // header with its cell padding measures about 176px, and a frame column about 96px), because a
  // column cut off at the edge reads as the end of the data. One frame column is the floor: the
  // full set stays in the table's own scroll box and in the screen-reader table, which has no
  // width and keeps ten.
  const maxTableFrames = $derived(
    dataTableVisibility === 'screen-reader-only'
      ? 10
      : Math.min(10, Math.max(1, Math.floor((measuredWidth - 176) / 96))),
  );
  const tableFrameStep = $derived(Math.max(1, Math.ceil(frames.length / maxTableFrames)));
  const tableBinStep = $derived(Math.max(1, Math.ceil(binCount / maxTableBins)));
  const tableFrames = $derived(
    frames
      .map((frame, frameIndex) => ({ frame, frameIndex }))
      .filter((_, index) => index % tableFrameStep === 0)
      .slice(0, maxTableFrames),
  );
  // Bins listed top-to-bottom to MATCH the visual: the SVG places bin 0 (lowest
  // frequency) at the bottom, so the table's first row is the highest sampled
  // bin and the last row is bin 0 — a screen-reader user reads the same vertical
  // frequency order they would see.
  const tableBinIndices = $derived(
    Array.from({ length: binCount }, (_, index) => index)
      .filter((index) => index % tableBinStep === 0)
      .slice(0, maxTableBins)
      .reverse(),
  );
  const isTruncated = $derived(frames.length > tableFrames.length || binCount > maxTableBins);
  const tableCaption = $derived(
    isTruncated
      ? `${dataTableCaption ?? label} (showing ${tableFrames.length} of ${frames.length} frames, ${tableBinIndices.length} of ${binCount} bins)`
      : (dataTableCaption ?? label),
  );

  function formatValue(value: number | null): string {
    if (value === null) return '—';
    return new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 }).format(value);
  }
</script>

<figure
  {...rest}
  {@attach observeResize}
  bind:this={rootElement}
  id={rootId}
  class={classNames('cinder-spectrogram', customClassName)}
  style:--_cinder-chart-foreground={resolvedTheme.foreground}
  style:--_cinder-chart-muted={resolvedTheme.muted}
  style:--_cinder-chart-grid={resolvedTheme.grid}
  style:--_cinder-chart-background={resolvedTheme.background}
  aria-label={label}
  aria-describedby={descriptionId}
>
  {#if description}
    <p id={descriptionId} class="cinder-spectrogram__description">{description}</p>
  {/if}
  <div
    class="cinder-spectrogram__viewport"
    style:height="{resolvedHeight}px"
    data-cinder-loading={loading || undefined}
  >
    {#if loading}
      <ChartState kind="loading" message="Loading…" content={loadingContent} />
    {:else if isEmpty}
      <ChartState kind="empty" message="No spectrogram data" content={empty} />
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
      <!-- The plot only renders with data and when not loading — otherwise the
           cells/labels would draw under the loading or empty overlay (frames may
           be present while loading, so isEmpty alone is not enough). -->
      {#if !loading && !isEmpty}
        <g transform={`translate(${marginLeft}, ${marginTop})`}>
          <!-- Frequency cells: a full frames × binCount rectangular grid. Ragged or
               non-finite cells render as the "missing" fill. Low frequency (bin 0)
               is at the bottom. -->
          {#each plotFrames as entry (entry.frameIndex)}
            {#each plotBins as bin (bin.binIndex)}
              <rect
                class="cinder-spectrogram__cell"
                x={entry.frameIndex * cellWidth}
                y={binY(bin.binIndex + bin.span - 1)}
                width={entry.span * cellWidth}
                height={bin.span * cellHeight}
                fill={cellFill(
                  plotBucketValue(entry.frameIndex, entry.span, bin.binIndex, bin.span),
                )}
                aria-hidden="true"
              />
            {/each}
          {/each}
          <!-- Y-axis frequency labels (bin 0 / lowest frequency at the bottom) -->
          {#each yLabels as yLabel, index (index)}
            {#if index % yLabelStep === 0}
              <text
                class="cinder-spectrogram__tick-label"
                x={-6}
                y={binY(index) + cellHeight / 2}
                text-anchor="end"
                dominant-baseline="middle">{yLabel}</text
              >
            {/if}
          {/each}
          <!-- X-axis time labels -->
          {#each frames as frame, index (index)}
            {#if index % xLabelStep === 0}
              <text
                class="cinder-spectrogram__tick-label"
                x={index * cellWidth + cellWidth / 2}
                y={plotHeight + 16}
                text-anchor="middle"
                dominant-baseline="auto">{frame.label}</text
              >
            {/if}
          {/each}
        </g>
      {/if}
    </svg>
  </div>
  {#if legend && !loading && !isEmpty && !domain.isEmpty}
    <!-- The colour key: the ramp the cells use, with the values at each end, so a dark cell is
         never an unlabelled shade. The numbers are also in the data table. -->
    <div class="cinder-spectrogram__legend" aria-hidden="true">
      <span class="cinder-spectrogram__legend-value">{formatValue(domain.min)}</span>
      <span
        class="cinder-spectrogram__legend-ramp"
        style:background="linear-gradient(to right in oklch, {ramp.low}, {ramp.high})"
      ></span>
      <span class="cinder-spectrogram__legend-value">{formatValue(domain.max)}</span>
    </div>
  {/if}
  {#if hasDataTable}
    {#if dataTableVisibility === 'screen-reader-only'}
      <!-- A table is a `display: table` box that never shrinks below its content, so the sr-only
           class on the table itself widened the page; this wrapper's overflow clip contains it. -->
      <div class={dataTableClass(dataTableVisibility)}>
        {@render dataTable(false)}
      </div>
    {:else}
      {@render dataTable(true)}
      {#if isTruncated}
        <!-- The table keeps a sample so no column is cut off; this says so where a sighted reader
             looks, not only in the caption. -->
        <p class="cinder-spectrogram__note">
          Showing {tableFrames.length} of {frames.length} frames and {tableBinIndices.length} of {binCount}
          frequency bins. The heatmap above shows all of them.
        </p>
      {/if}
    {/if}
  {/if}
</figure>

{#snippet dataTable(scrollable: boolean)}
  <!-- A visible table keeps only the frame columns that fit its box (see `maxTableFrames`), and
       still scrolls inside its own box rather than widening the page. A visually hidden table has
       no scroll box to tab to. -->
  <TableRoot caption={tableCaption} {scrollable}>
    <TableHeader>
      <TableRow>
        <TableHeaderCell label="Frequency bin">Frequency bin</TableHeaderCell>
        {#each tableFrames as entry (entry.frameIndex)}
          <TableHeaderCell label={entry.frame.label} align="right"
            >{entry.frame.label}</TableHeaderCell
          >
        {/each}
      </TableRow>
    </TableHeader>
    <TableBody>
      {#each tableBinIndices as binIndex (binIndex)}
        <TableRow>
          <TableCell as="th">{yLabels[binIndex] ?? binIndex}</TableCell>
          {#each tableFrames as entry (entry.frameIndex)}
            <TableCell align="right"
              >{formatValue(binValueAt(entry.frameIndex, binIndex))}</TableCell
            >
          {/each}
        </TableRow>
      {/each}
    </TableBody>
  </TableRoot>
{/snippet}
