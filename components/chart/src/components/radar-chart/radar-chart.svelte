<script lang="ts" module>
  export type {
    RadarChartAxis,
    RadarChartProps,
    RadarChartSchemaProps,
    RadarChartSeries,
  } from './radar-chart.types.ts';
</script>

<script lang="ts">
  import {
    assertUniqueSeriesIds,
    assertValidChartNumber,
    chartPaletteColor,
    dataTableClass,
    formatDataTableCaption,
    formatNumericValue,
    legendVisible,
    resolveChartTheme,
    type ChartTarget,
  } from '../../_internal/chart/chart-utilities.ts';
  import { ChartInteraction } from '../../_internal/chart/chart-interaction.svelte.ts';
  import ChartDataTable from '../_internal/chart-data-table.svelte';
  import ChartState from '../_chart-state/chart-state.svelte';
  import ChartTooltip from '../_internal/chart-tooltip.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import {
    layoutRadar,
    niceMaximum,
    polygonPoints,
    RADAR_RING_LABEL_MINIMUM_RADIUS,
    vertexPoint,
  } from './radar-chart-geometry.ts';
  import type { RadarChartProps } from './radar-chart.types.ts';
  import './radar-chart.css';

  const DASH_PATTERNS = ['none', '6 3', '2 3'] as const;
  const MISSING_VALUE = '—';

  let {
    label,
    description,
    axes,
    series,
    max,
    levels = 4,
    height = 320,
    legendPosition = 'bottom',
    hiddenSeriesIds = $bindable([]),
    loading = false,
    dataTableCaption,
    dataTableVisibility = 'screen-reader-only',
    theme,
    tooltip = false,
    class: customClassName,
    empty,
    loadingContent,
    id,
    ...rest
  }: RadarChartProps = $props();

  const generatedId = $props.id();
  const rootId = $derived(id ?? generatedId);
  const descriptionId = $derived(description ? `${rootId}-description` : undefined);

  const interaction = new ChartInteraction();
  let rootElement = $state<HTMLElement>();

  $effect(() => {
    if (!rootElement) return;
    return interaction.observeResize(rootElement);
  });

  function finiteValue(value: number | null | undefined): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  }

  function valueFor(
    values: Record<string, number | null | undefined>,
    axisId: string,
  ): number | undefined {
    return Object.hasOwn(values, axisId) ? finiteValue(values[axisId]) : undefined;
  }

  const model = $derived.by(() => {
    assertUniqueSeriesIds('radar-chart', series);
    const seenAxes = new Set<string>();
    for (const axis of axes) {
      if (seenAxes.has(axis.id)) {
        throw new Error(
          `[cinder/radar-chart] rule=duplicate-axis-id axis="${axis.id}": duplicate axis ids are not supported.`,
        );
      }
      seenAxes.add(axis.id);
    }
    if (max !== undefined) assertValidChartNumber('radar-chart', 'invalid-max', max, 'max');
    if (!Number.isInteger(levels) || levels < 1) {
      throw new Error(
        `[cinder/radar-chart] rule=invalid-levels levels="${levels}": expected a positive integer.`,
      );
    }

    const resolvedTheme = resolveChartTheme(theme);
    const visible = series
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => !hiddenSeriesIds.includes(item.id));
    let largest = 0;
    for (const { item } of visible) {
      for (const axis of axes) {
        largest = Math.max(largest, valueFor(item.values, axis.id) ?? 0);
      }
    }
    const outerValue = max ?? niceMaximum(largest);
    const layout = layoutRadar({
      width: interaction.measuredWidth,
      height,
      axisLabels: axes.map((axis) => axis.label),
    });
    const count = axes.length;
    const at = (axisIndex: number, fraction: number) =>
      vertexPoint(axisIndex, count, layout.radius, fraction, layout.centerX, layout.centerY);

    const polygons = visible.map(({ item, index }) => {
      const color = item.color ?? chartPaletteColor(index, resolvedTheme.palette);
      const vertices = axes.map((axis, axisIndex) => {
        const actual = valueFor(item.values, axis.id);
        const fraction = actual === undefined ? 0 : Math.min(1, Math.max(0, actual / outerValue));
        return { axis, axisIndex, actual, point: at(axisIndex, fraction) };
      });
      const targets: ChartTarget[] = [];
      for (const { axis, axisIndex, actual, point } of vertices) {
        if (actual === undefined) continue;
        targets.push({
          id: `${item.id}:${axis.id}`,
          seriesId: item.id,
          seriesLabel: item.label,
          xLabel: axis.label,
          valueLabel: formatNumericValue(actual, undefined, item.valueFormatter, {
            seriesId: item.id,
            seriesLabel: item.label,
            index: axisIndex,
          }),
          x: point.x,
          y: point.y,
          color,
        });
      }
      return {
        item,
        color,
        dash: DASH_PATTERNS[index % DASH_PATTERNS.length],
        points: polygonPoints(vertices.map((vertex) => vertex.point)),
        targets,
      };
    });

    const rings = Array.from({ length: levels }, (_, level) => {
      const fraction = (level + 1) / levels;
      return {
        fraction,
        points: polygonPoints(axes.map((_axis, axisIndex) => at(axisIndex, fraction))),
        label: formatNumericValue(outerValue * fraction, undefined, undefined, { index: level }),
        // On the ring's edge midway between the first two spokes: no spoke or axis label runs
        // through it, so a tick never sits under the first axis label.
        labelPoint: at(0.5, fraction * Math.cos(Math.PI / count)),
      };
    });

    const tableRows = axes.map((axis) => ({
      id: axis.id,
      header: axis.label,
      cells: series.map((item, itemIndex) => {
        const value = valueFor(item.values, axis.id);
        return value === undefined
          ? MISSING_VALUE
          : formatNumericValue(value, undefined, item.valueFormatter, {
              seriesId: item.id,
              seriesLabel: item.label,
              index: itemIndex,
            });
      }),
    }));

    return {
      theme: resolvedTheme,
      empty: axes.length < 3 || series.length === 0,
      layout,
      rings,
      spokes: axes.map((_axis, axisIndex) => at(axisIndex, 1)),
      polygons,
      tableRows,
      targets: polygons.flatMap((polygon) => polygon.targets),
    };
  });

  // The tooltip positions itself from the target's pixel coordinates, which are already in
  // viewport space for this chart, so it needs no plot margins.
  const tooltipGeometry = {
    plotWidth: 0,
    plotHeight: 0,
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
  };
  // The axis names sit just outside the plot, so a readout above a point in the upper half would
  // cover the very label that names the value: it opens toward the centre there, and above the
  // point everywhere else.
  const tooltipPlacement = $derived.by(() => {
    const active = interaction.activeTarget;
    if (!active) return 'top' as const;
    const dx = active.x - model.layout.centerX;
    const dy = active.y - model.layout.centerY;
    // Always open toward the centre, along the axis the point sits furthest out on.
    if (Math.abs(dx) > Math.abs(dy)) return dx < 0 ? ('right' as const) : ('left' as const);
    return dy < 0 ? ('bottom' as const) : ('top' as const);
  });
  const keyboardEnabled = $derived(tooltip !== false && model.targets.length > 0);
  const legendShown = $derived(legendVisible(legendPosition, series.length) && series.length > 1);
  const showPlot = $derived(!loading && !model.empty);
  // The plot takes only the height it needs in a narrow container; loading and empty states keep
  // the full requested height so they do not jump when data arrives.
  const viewportHeight = $derived(showPlot ? model.layout.height : height);
  // Overlapping translucent fills turn muddy, so each extra series draws a fainter fill.
  const fillOpacity = $derived(
    model.polygons.length > 2 ? 0.08 : model.polygons.length > 1 ? 0.12 : 0.18,
  );

  $effect(() => {
    interaction.clearStaleTargets(loading, model.empty, model.targets);
  });

  function handleTargetKeydown(event: KeyboardEvent): void {
    interaction.activateByKeyboard(event, rootElement!, model.targets, keyboardEnabled);
  }
</script>

{#snippet legend()}
  <div class="cinder-radar-chart__legend" aria-label="Series">
    {#each series as item, index (item.id)}
      <button
        type="button"
        aria-pressed={!hiddenSeriesIds.includes(item.id)}
        onclick={() => (hiddenSeriesIds = interaction.toggleSeries(hiddenSeriesIds, item.id))}
      >
        <span style:background={item.color ?? chartPaletteColor(index, model.theme.palette)}
        ></span>{item.label}
      </button>
    {/each}
  </div>
{/snippet}

<figure
  {...rest}
  bind:this={rootElement}
  id={rootId}
  class={classNames('cinder-radar-chart', customClassName)}
  style:--_cinder-chart-foreground={model.theme.foreground}
  style:--_cinder-chart-muted={model.theme.muted}
  style:--_cinder-chart-grid={model.theme.grid}
  style:--_cinder-chart-background={model.theme.background}
  aria-label={label}
  aria-describedby={descriptionId}
>
  {#if description}
    <p id={descriptionId} class="cinder-radar-chart__description">{description}</p>
  {/if}

  {#if legendShown && legendPosition === 'top'}{@render legend()}{/if}

  <div
    class="cinder-radar-chart__viewport"
    style:height="{viewportHeight}px"
    data-cinder-loading={loading || undefined}
  >
    {#if loading}
      <ChartState kind="loading" message="Loading chart…" content={loadingContent} />
    {:else if model.empty}
      <ChartState kind="empty" message="No chart data" content={empty} />
    {/if}
    <svg
      viewBox={`0 0 ${interaction.measuredWidth} ${viewportHeight}`}
      role={showPlot ? 'img' : undefined}
      aria-label={showPlot ? label : undefined}
      aria-describedby={showPlot ? descriptionId : undefined}
      aria-hidden={showPlot ? undefined : 'true'}
    >
      {#if showPlot}
        <g class="cinder-radar-chart__grid" aria-hidden="true">
          {#each model.rings as ring, ringIndex (ring.fraction)}
            <polygon
              class={classNames(
                'cinder-radar-chart__ring',
                ringIndex === model.rings.length - 1 && 'cinder-radar-chart__ring--outer',
              )}
              points={ring.points}
            />
          {/each}
          {#each model.spokes as spoke, spokeIndex (spokeIndex)}
            <line
              class="cinder-radar-chart__spoke"
              x1={model.layout.centerX}
              y1={model.layout.centerY}
              x2={spoke.x}
              y2={spoke.y}
            />
          {/each}
        </g>
        <g aria-hidden="true">
          {#each axes as axis, axisIndex (axis.id)}
            {const placed = $derived(model.layout.labels[axisIndex])}
            {#if placed}
              <text
                class="cinder-radar-chart__axis-label"
                x={placed.x}
                y={placed.y}
                text-anchor={placed.anchor}
                ><title>{axis.label}</title
                >{#each placed.lines as line, lineIndex (lineIndex)}<tspan
                    x={placed.x}
                    dy={lineIndex === 0 ? 0 : placed.lineHeight}>{line}</tspan
                  >{/each}</text
              >
            {/if}
          {/each}
        </g>
        {#each model.polygons as polygon (polygon.item.id)}
          <g data-cinder-series-id={polygon.item.id} aria-hidden="true">
            <polygon
              class="cinder-radar-chart__area"
              points={polygon.points}
              fill-opacity={fillOpacity}
              style:fill={polygon.color}
            />
            <polygon
              class="cinder-radar-chart__outline"
              points={polygon.points}
              fill="none"
              stroke-width="2"
              stroke-linejoin="round"
              style:stroke={polygon.color}
              style:stroke-dasharray={polygon.dash}
            />
            {#each polygon.targets as target (target.id)}
              <circle
                class="cinder-radar-chart__point"
                cx={target.x}
                cy={target.y}
                r="3"
                style:fill={polygon.color}
              />
            {/each}
          </g>
        {/each}
        <!-- Scale numbers are drawn after the series, with a halo, so a polygon edge or fill never
             runs through them. -->
        <g aria-hidden="true">
          {#each model.rings as ring, ringIndex (ring.fraction)}
            <!-- A small plot keeps only the outer value: four numbers crowd a plot this size and a
                 series edge is certain to cross one of them. -->
            {#if model.layout.radius >= RADAR_RING_LABEL_MINIMUM_RADIUS || ringIndex === model.rings.length - 1}<text
                class="cinder-radar-chart__ring-label"
                x={ring.labelPoint.x + 6}
                y={ring.labelPoint.y}
                dominant-baseline="middle">{ring.label}</text
              >{/if}
          {/each}
        </g>
        {#if tooltip}
          {#each model.targets as target (target.id)}
            <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (A data point takes focus so a keyboard reader reaches its value and tooltip; it does nothing when pressed, so it is an image, not a button.) -->
            <circle
              class="cinder-radar-chart__focus-target"
              cx={target.x}
              cy={target.y}
              r="8"
              tabindex="0"
              role="img"
              data-cinder-target-id={target.id}
              data-cinder-series-id={target.seriesId}
              aria-label={`${target.seriesLabel}, ${target.xLabel}, ${target.valueLabel}`}
              aria-describedby={interaction.activeTarget?.id === target.id
                ? `${rootId}-tooltip`
                : undefined}
              onfocus={() => (interaction.focusedTarget = target)}
              onblur={() => (interaction.focusedTarget = undefined)}
              onkeydown={handleTargetKeydown}
              onpointerenter={() => (interaction.pointerTarget = target)}
              onpointerleave={() => interaction.clearPointerTarget()}
            />
          {/each}
        {/if}
      {/if}
    </svg>
    {#if tooltip}
      <ChartTooltip
        id={`${rootId}-tooltip`}
        target={interaction.activeTarget}
        geometry={tooltipGeometry}
        placement={tooltipPlacement}
        content={tooltip}
      />
    {/if}
  </div>

  {#if dataTableVisibility !== 'hidden'}
    <ChartDataTable
      caption={formatDataTableCaption(
        dataTableCaption ?? label,
        model.tableRows.length,
        model.tableRows.length,
      )}
      headers={['Axis', ...series.map((item) => item.label)]}
      rows={model.tableRows}
      visibilityClass={dataTableClass(dataTableVisibility)}
      figureColumns="all"
    />
  {/if}

  {#if legendShown && legendPosition === 'bottom'}{@render legend()}{/if}
</figure>
