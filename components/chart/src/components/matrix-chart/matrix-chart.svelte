<script lang="ts" module>
  export type { MatrixChartProps, MatrixChartSchemaProps } from './matrix-chart.types.ts';
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import {
    createChartGeometry,
    dataTableClass,
    observeChartFontLoading,
    resolveChartTheme,
  } from '../../_internal/chart/chart-utilities.ts';
  import ChartDataTable from '../_internal/chart-data-table.svelte';
  import ChartState from '../_chart-state/chart-state.svelte';
  import {
    heatmapCellFill,
    heatmapDomain,
    heatmapLabelFill,
    heatmapRamp,
    toFiniteOrNull,
  } from '../../_internal/chart/heatmap-utilities.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { useResizeObserver } from '@lostgradient/foundation/utilities/use-resize-observer.svelte.ts';
  import type { MatrixChartProps } from './matrix-chart.types.ts';
  import './matrix-chart.css';

  let {
    label,
    description,
    data,
    xField,
    yField,
    valueField,
    colorScale = 'sequential',
    cellLabelsVisible = true,
    legend = true,
    legendLabel,
    rowHeader,
    height = 280,
    loading = false,
    dataTableCaption,
    dataTableVisibility = 'screen-reader-only',
    theme,
    class: customClassName,
    empty,
    loadingContent,
    id,
    ...rest
  }: MatrixChartProps = $props();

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
  const MAXIMUM_CELL_ASPECT = 2;
  const MAXIMUM_CELL_LABEL_SIZE = 16;

  const observeResize = useResizeObserver((entries) => {
    const entry = entries[0];
    // Ignore zero-width measurements (element hidden / display:none) so the
    // last good width is kept instead of collapsing the chart geometry.
    if (entry && entry.contentRect.width > 0) measuredWidth = entry.contentRect.width;
  });

  // Collect unique x and y labels in insertion order
  const xLabels = $derived.by(() => {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const datum of data) {
      const value = datum[xField];
      if (value === null || value === undefined) continue;
      const xLabel = String(value);
      if (!seen.has(xLabel)) {
        seen.add(xLabel);
        result.push(xLabel);
      }
    }
    return result;
  });

  const yLabels = $derived.by(() => {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const datum of data) {
      const value = datum[yField];
      if (value === null || value === undefined) continue;
      const yLabel = String(value);
      if (!seen.has(yLabel)) {
        seen.add(yLabel);
        result.push(yLabel);
      }
    }
    return result;
  });

  const geometry = $derived(
    createChartGeometry(measuredWidth, height, {
      xTickLabels: xLabels,
      yTickLabels: yLabels,
      xTickPosition: 'top',
      measureText,
      measurementElement: rootElement,
      measurementVersion,
    }),
  );
  const { plotWidth, plotHeight, marginTop, marginLeft } = $derived(geometry);

  const isEmpty = $derived(xLabels.length === 0 || yLabels.length === 0);

  // Cell pixel dimensions
  const cellHeight = $derived(yLabels.length > 0 ? plotHeight / yLabels.length : 0);
  // A cell is never wider than twice its height (and at least 4rem), so a grid of few columns in
  // a wide container is a compact block of squarish cells and not a few slabs 400px across.
  const cellWidth = $derived(
    xLabels.length > 0
      ? Math.min(plotWidth / xLabels.length, Math.max(cellHeight * MAXIMUM_CELL_ASPECT, 64))
      : 0,
  );
  // The number in a cell grows with the cell, between the axis-label size and a readable 16px.
  const cellLabelSize = $derived(
    Math.round(
      Math.min(MAXIMUM_CELL_LABEL_SIZE, Math.max(11, Math.min(cellWidth, cellHeight) * 0.3)),
    ),
  );

  // Build value lookup and find min/max for color scaling
  type CellData = {
    /** Stable, collision-free key built from the grid indices (labels may contain `::`). */
    key: string;
    xLabel: string;
    yLabel: string;
    value: number | null;
    x: number;
    y: number;
    width: number;
    height: number;
  };

  // Nested x → (y → value) lookup. A nested map avoids the string-join collision
  // where `x="A::B", y="C"` and `x="A", y="B::C"` would share a flat `A::B::C` key.
  const valueLookup = $derived.by((): Map<string, Map<string, number | null>> => {
    const lookup = new Map<string, Map<string, number | null>>();
    for (const datum of data) {
      const xRaw = datum[xField];
      const yRaw = datum[yField];
      if (xRaw === null || xRaw === undefined) continue;
      if (yRaw === null || yRaw === undefined) continue;
      const xKey = String(xRaw);
      const yKey = String(yRaw);
      let column = lookup.get(xKey);
      if (!column) {
        column = new Map<string, number | null>();
        lookup.set(xKey, column);
      }
      // Non-finite values (NaN / Infinity) are treated as missing rather than
      // poisoning the domain, normalization, and color-mix percentages.
      column.set(yKey, toFiniteOrNull(datum[valueField]));
    }
    return lookup;
  });

  function lookupValue(xLabel: string, yLabel: string): number | null {
    return valueLookup.get(xLabel)?.get(yLabel) ?? null;
  }

  const cells = $derived.by((): CellData[] => {
    const result: CellData[] = [];
    for (const [yIndex, currentYLabel] of yLabels.entries()) {
      for (const [xIndex, currentXLabel] of xLabels.entries()) {
        result.push({
          key: `${xIndex}:${yIndex}`,
          xLabel: currentXLabel,
          yLabel: currentYLabel,
          value: lookupValue(currentXLabel, currentYLabel),
          x: xIndex * cellWidth,
          y: yIndex * cellHeight,
          width: cellWidth,
          height: cellHeight,
        });
      }
    }
    return result;
  });

  // Domain over the finite values only (shared with Spectrogram). Diverging is
  // zero-centred inside the utility so 0 always maps to the neutral midpoint.
  const domain = $derived(heatmapDomain(cells.map((cell) => cell.value)));

  // Cinder's shared ramp tokens, unless the page passes its own palette.
  const ramp = $derived(heatmapRamp(theme?.palette, theme?.background));

  function cellFill(value: number | null): string {
    return heatmapCellFill(value, domain, colorScale, ramp);
  }

  // Hoisted so a dense grid's ~3x(rows*cols) formatting calls (tooltip
  // title, visible label, and data-table fallback per cell) reuse one
  // formatter instead of constructing a new Intl.NumberFormat per call.
  const numberFormatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

  function formatValue(value: number | null): string {
    if (value === null) return '';
    return numberFormatter.format(value);
  }

  // The colour key runs over the colours the cells actually take: the fill of the lowest value to
  // the fill of the highest, through the neutral middle only when the data crosses zero. A
  // diverging chart of all-positive values therefore shows just the half of the ramp it uses,
  // never a blue end no cell has.
  const legendBackground = $derived.by(() => {
    if (colorScale !== 'diverging') {
      return `linear-gradient(to right in oklch, ${ramp.low}, ${ramp.high})`;
    }
    const stops = [cellFill(domain.min)];
    if (domain.min < 0 && domain.max > 0) {
      const middle = (-domain.min / (domain.max - domain.min)) * 100;
      stops.push(`${cellFill(0)} ${middle}%`);
    }
    stops.push(cellFill(domain.max));
    return `linear-gradient(to right in oklab, ${stops.join(', ')})`;
  });

  // Black or white, whichever keeps 4.5:1 on the cell's own fill; never a ramp colour.
  function cellLabelFill(value: number | null): string {
    return heatmapLabelFill(value === null ? null : cellFill(value), resolvedTheme.muted);
  }

  const hasDataTable = $derived(dataTableVisibility !== 'hidden');

  // Pointer hover tracking: the key of the cell under the pointer, or null.
  // Each cell rect sets this on pointerenter; the plot group clears it on leave.
  // Hovering a cell also surfaces its native <title> (the value-on-hover tooltip).
  let hoveredCellKey = $state<string | null>(null);

  function handlePlotPointerLeave(): void {
    hoveredCellKey = null;
  }

  // Table rows for the data table fallback: xLabel × yLabel grid. Reuses the
  // nested lookup (O(1) per cell) instead of scanning the flattened cells array.
  const tableRows = $derived.by(() => {
    return yLabels.map((currentYLabel) => {
      const values = xLabels.map((currentXLabel) => ({
        xLabel: currentXLabel,
        value: lookupValue(currentXLabel, currentYLabel),
      }));
      return { yLabel: currentYLabel, values };
    });
  });
</script>

<figure
  {...rest}
  {@attach observeResize}
  bind:this={rootElement}
  id={rootId}
  class={classNames('cinder-matrix-chart', customClassName)}
  style:--_cinder-chart-foreground={resolvedTheme.foreground}
  style:--_cinder-chart-muted={resolvedTheme.muted}
  style:--_cinder-chart-grid={resolvedTheme.grid}
  style:--_cinder-chart-background={resolvedTheme.background}
  aria-label={label}
  aria-describedby={descriptionId}
  data-cinder-color-scale={colorScale}
>
  {#if description}
    <p id={descriptionId} class="cinder-matrix-chart__description">{description}</p>
  {/if}
  <div
    class="cinder-matrix-chart__viewport"
    style:height="{height}px"
    data-cinder-loading={loading || undefined}
  >
    {#if loading}
      <ChartState kind="loading" message="Loading chart…" content={loadingContent} />
    {:else if isEmpty}
      <ChartState kind="empty" message="No chart data" content={empty} />
    {/if}
    <svg
      role="img"
      viewBox={`0 0 ${measuredWidth} ${height}`}
      aria-hidden={loading || isEmpty ? 'true' : undefined}
      aria-labelledby={!loading && !isEmpty ? `${rootId}-svg-title` : undefined}
    >
      {#if !loading && !isEmpty}
        <title id="{rootId}-svg-title">{label}</title>
      {/if}
      <!-- The plot only renders with data and when not loading — otherwise the
           heatmap cells/labels would draw under the loading or empty overlay
           (data may be present while loading, so isEmpty alone is not enough). -->
      {#if !loading && !isEmpty}
        <!-- Clearing on plot-level leave (not per-cell) avoids a stale highlight
             flickering at the sub-pixel seams between cells, whose dimensions are
             fractional (plotWidth / xLabels.length). -->
        <g
          role="presentation"
          transform={`translate(${marginLeft}, ${marginTop})`}
          onpointerleave={handlePlotPointerLeave}
        >
          <!-- X-axis labels (column headers) -->
          {#each xLabels as xLabel, index (xLabel)}
            <text
              class="cinder-matrix-chart__tick-label"
              x={index * cellWidth + cellWidth / 2}
              y={-8}
              text-anchor="middle"
              dominant-baseline="auto">{xLabel}</text
            >
          {/each}
          <!-- Y-axis labels (row headers) -->
          {#each yLabels as yLabel, index (yLabel)}
            <text
              class="cinder-matrix-chart__tick-label"
              x={-8}
              y={index * cellHeight + cellHeight / 2}
              text-anchor="end"
              dominant-baseline="middle">{yLabel}</text
            >
          {/each}
          <!-- Matrix cells -->
          {#each cells as cell (cell.key)}
            <g class="cinder-matrix-chart__cell-group">
              <rect
                class="cinder-matrix-chart__cell"
                x={cell.x}
                y={cell.y}
                width={cell.width}
                height={cell.height}
                fill={cellFill(cell.value)}
                aria-hidden="true"
                data-cinder-empty={cell.value === null ? '' : undefined}
                data-cinder-x={cell.xLabel}
                data-cinder-y={cell.yLabel}
                data-cinder-active={hoveredCellKey === cell.key ? '' : undefined}
                onpointerenter={() => (hoveredCellKey = cell.key)}
              >
                <title
                  >{cell.xLabel} × {cell.yLabel}: {cell.value !== null
                    ? formatValue(cell.value)
                    : 'no data'}</title
                >
              </rect>
              {#if cellLabelsVisible && cell.value !== null}
                <text
                  class="cinder-matrix-chart__cell-label"
                  x={cell.x + cell.width / 2}
                  y={cell.y + cell.height / 2}
                  text-anchor="middle"
                  dominant-baseline="middle"
                  style:fill={cellLabelFill(cell.value)}
                  style:font-size="{cellLabelSize}px"
                  aria-hidden="true">{formatValue(cell.value)}</text
                >
              {/if}
            </g>
          {/each}
        </g>
      {/if}
    </svg>
  </div>
  {#if legend && !loading && !isEmpty && !domain.isEmpty}
    <!-- The colour key: the ramp the cells use with the values at its ends (and its middle, when
         diverging), so a darker cell is never an unlabelled shade. The numbers are also in the
         data table. -->
    <div class="cinder-matrix-chart__legend" aria-hidden="true">
      {#if legendLabel}<span class="cinder-matrix-chart__legend-label">{legendLabel}</span>{/if}
      <span class="cinder-matrix-chart__legend-value">{formatValue(domain.min)}</span>
      <span
        class="cinder-matrix-chart__legend-ramp"
        style:--_cinder-legend-gradient={legendBackground}
      ></span>
      <span class="cinder-matrix-chart__legend-value">{formatValue(domain.max)}</span>
    </div>
  {/if}
  {#if hasDataTable}
    <ChartDataTable
      caption={dataTableCaption ?? label}
      headers={[rowHeader ?? yField, ...xLabels]}
      rows={tableRows.map((row) => ({
        id: row.yLabel,
        header: row.yLabel,
        cells: row.values.map((cell) => (cell.value !== null ? formatValue(cell.value) : '—')),
      }))}
      visibilityClass={dataTableClass(dataTableVisibility)}
      figureColumns="all"
    />
  {/if}
</figure>
