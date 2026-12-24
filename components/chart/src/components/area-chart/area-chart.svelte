<script lang="ts" module>
  export type { AreaChartProps, AreaChartSchemaProps } from './area-chart.types.ts';
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import { PLOT_CLIP_BLEED } from '../../_internal/chart/chart-axis-range.ts';
  import { ChartScrub } from '../../_internal/chart/chart-scrub.svelte.ts';
  import {
    assertValidNonNegativeInteger,
    chartPaletteColor,
    chartResourceId,
    createCartesianModel,
    dataTableClass,
    formatDataTableCaption,
    formatNumericValue,
    legendVisible,
    observeChartFontLoading,
    type ChartTarget,
  } from '../../_internal/chart/chart-utilities.ts';
  import {
    DEFAULT_CHART_FOCUS_RING_STROKE_PADDING,
    createPointFocusRingGeometry,
  } from '../../_internal/chart/chart-focus-ring.ts';
  import { ChartInteraction } from '../../_internal/chart/chart-interaction.svelte.ts';
  import { lineStyleDash } from '../../_internal/chart/chart-line-style.ts';
  import ChartAnnotations from '../_internal/chart-annotations.svelte';
  import ChartDataTable from '../_internal/chart-data-table.svelte';
  import ChartState from '../_chart-state/chart-state.svelte';
  import ChartScrubber from '../_internal/chart-scrubber.svelte';
  import ChartTooltip from '../_internal/chart-tooltip.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { AreaChartProps } from './area-chart.types.ts';
  import './area-chart.css';

  let {
    label,
    description,
    series,
    mode = 'single',
    height = 280,
    xAxis,
    yAxis,
    legendPosition = 'top',
    hiddenSeriesIds = $bindable([]),
    loading = false,
    dataTableCaption,
    dataTableVisibility = 'screen-reader-only',
    maximumInteractivePoints = 500,
    theme,
    tooltip = false,
    mark,
    referenceLines,
    markers,
    interactionMode = 'point',
    selectedX = $bindable(),
    onSelectedXChange,
    class: customClassName,
    empty,
    loadingContent,
    id,
    ...rest
  }: AreaChartProps = $props();

  const generatedId = $props.id();
  const rootId = $derived(id ?? generatedId);
  const descriptionId = $derived(description ? `${rootId}-description` : undefined);

  // Shared interaction state — pointer/keyboard targets and resize measurement.
  // Pointer axis defaults to 'x', which is correct for line/area charts.
  const interaction = new ChartInteraction();

  let rootElement = $state<HTMLElement>();
  let measureText = $state(false);
  let measurementVersion = $state(0);
  onMount(() => {
    measureText = true;
    return observeChartFontLoading(() => {
      measurementVersion += 1;
    });
  });

  $effect(() => {
    if (!rootElement) return;
    return interaction.observeResize(rootElement);
  });

  const model = $derived(
    createCartesianModel({
      componentId: 'area-chart',
      series,
      hiddenSeriesIds,
      width: interaction.measuredWidth,
      height,
      xAxis,
      yAxis,
      stackedArea: mode === 'stacked',
      // An area runs edge to edge: it spans the whole axis instead of starting and stopping
      // half a step in, which would misstate the range it covers.
      pointPadding: 0,
      theme,
      measureText,
      measurementElement: rootElement,
      measurementVersion,
      referenceLines,
      markers,
    }),
  );
  const dashBySeriesId = $derived(
    new Map(
      series.flatMap((item) =>
        item.lineStyle ? [[item.id, lineStyleDash(item.lineStyle)] as const] : [],
      ),
    ),
  );
  const scrubbing = $derived(interactionMode === 'scrub');
  const scrub = new ChartScrub(() => ({
    model,
    series,
    hiddenSeriesIds,
    xAxis,
    yAxis,
    selectedX,
    select: (value) => {
      selectedX = value;
      onSelectedXChange?.(value);
    },
  }));
  const keyboardEnabled = $derived(
    !scrubbing && model.targets.length > 0 && model.targets.length <= maximumInteractivePoints,
  );
  const clipId = $derived(model.clipped ? chartResourceId(rootId, 'clip', 'plot') : undefined);
  const clipPath = $derived(clipId ? `url(#${clipId})` : undefined);
  const warnings = $derived.by(() => {
    if (loading || model.empty) return '';
    const selection = scrubbing ? scrub.selectionWarning : undefined;
    return [...model.annotations.warnings, ...(selection ? [selection] : [])].join('\n');
  });
  $effect(() => {
    if (!warnings) return;
    for (const warning of warnings.split('\n')) devWarn(`[cinder/area-chart] ${warning}`);
  });
  const hasDataTable = $derived(dataTableVisibility !== 'hidden');
  const guidanceId = $derived(
    !scrubbing && !keyboardEnabled && hasDataTable && model.targets.length > 0
      ? `${rootId}-table-guidance`
      : undefined,
  );
  const focusedTarget = $derived.by(() => {
    const currentTarget = interaction.focusedTarget;
    if (!currentTarget) return undefined;
    return model.targets.find((target) => target.id === currentTarget.id);
  });
  let keyboardFocusModality = $state(false);
  let focusVisibleTargetId = $state<string>();
  const focusRingTarget = $derived(
    keyboardFocusModality && focusedTarget && focusVisibleTargetId === focusedTarget.id
      ? focusedTarget
      : undefined,
  );
  const pointFocusRing = $derived(
    focusRingTarget
      ? createPointFocusRingGeometry({
          target: focusRingTarget,
          plotWidth: model.geometry.plotWidth,
          plotHeight: model.geometry.plotHeight,
          strokePadding: DEFAULT_CHART_FOCUS_RING_STROKE_PADDING,
        })
      : null,
  );

  $effect(() => {
    assertValidNonNegativeInteger(
      'area-chart',
      'invalid-maximum-interactive-points',
      maximumInteractivePoints,
      'maximumInteractivePoints',
    );
  });

  $effect(() => {
    interaction.clearStaleTargets(loading, model.empty, model.targets);
  });

  const sliderDrawn = $derived(scrubbing && !loading && !model.empty && scrub.positions.length > 0);
  $effect(() => scrub.settle(sliderDrawn));

  function rememberKeyboardFocusModality(event: KeyboardEvent): void {
    if (
      event.key === 'Tab' ||
      event.key === 'Home' ||
      event.key === 'End' ||
      event.key.startsWith('Arrow')
    ) {
      keyboardFocusModality = true;
    }
  }

  function clearKeyboardFocusModality(): void {
    keyboardFocusModality = false;
    focusVisibleTargetId = undefined;
  }

  function handleTargetFocus(target: ChartTarget): void {
    interaction.focusedTarget = target;
    focusVisibleTargetId = keyboardFocusModality ? target.id : undefined;
  }

  function handleTargetBlur(): void {
    interaction.focusedTarget = undefined;
    focusVisibleTargetId = undefined;
  }

  function handleTargetKeydown(event: KeyboardEvent): void {
    rememberKeyboardFocusModality(event);
    interaction.activateByKeyboard(event, rootElement!, model.targets, keyboardEnabled);
  }
</script>

<svelte:window
  onkeydown={rememberKeyboardFocusModality}
  onpointerdown={clearKeyboardFocusModality}
/>

<figure
  {...rest}
  bind:this={rootElement}
  id={rootId}
  class={classNames('cinder-area-chart', customClassName)}
  style:--_cinder-chart-foreground={model.theme.foreground}
  style:--_cinder-chart-muted={model.theme.muted}
  style:--_cinder-chart-grid={model.theme.grid}
  style:--_cinder-chart-background={model.theme.background}
  aria-label={label}
  aria-describedby={descriptionId}
  aria-busy={loading || undefined}
  data-cinder-mode={mode}
>
  {#if description}<p id={descriptionId} class="cinder-area-chart__description">
      {description}
    </p>{/if}
  {#if legendVisible(legendPosition, series.length) && legendPosition === 'top'}
    <div class="cinder-area-chart__legend" aria-label="Series">
      {#each series as item, index (item.id)}
        {#if series.length === 1}
          <!-- Hiding the only series would blank the chart, so it is a plain key, not a toggle. -->
          <div class="cinder-area-chart__legend-key">
            <span style:background={item.color ?? chartPaletteColor(index, model.theme.palette)}
            ></span>{item.label}
          </div>
        {:else}
          <button
            type="button"
            aria-pressed={!hiddenSeriesIds.includes(item.id)}
            onclick={() => (hiddenSeriesIds = interaction.toggleSeries(hiddenSeriesIds, item.id))}
            ><span style:background={item.color ?? chartPaletteColor(index, model.theme.palette)}
            ></span>{item.label}</button
          >
        {/if}
      {/each}
      {#if mode === 'stacked'}
        <small class="cinder-area-chart__legend-note"
          >Stacked: each band adds to the one below.</small
        >
      {/if}
    </div>
  {/if}
  <div
    class="cinder-area-chart__viewport"
    style:height="{height}px"
    data-cinder-loading={loading || undefined}
  >
    {#if loading}
      <ChartState kind="loading" message="Loading chart…" content={loadingContent} />
    {:else if model.empty}
      <ChartState kind="empty" message="No chart data" content={empty} />
    {/if}
    <svg
      viewBox={`0 0 ${interaction.measuredWidth} ${height}`}
      aria-hidden={loading || model.empty ? 'true' : undefined}
      aria-labelledby={!loading && !model.empty ? `${rootId}-svg-title` : undefined}
    >
      {#if !loading && !model.empty}
        <title id="{rootId}-svg-title">{label}</title>
        <g transform={`translate(${model.geometry.marginLeft}, ${model.geometry.marginTop})`}>
          {#if clipId}
            <clipPath id={clipId}>
              <rect
                x={-PLOT_CLIP_BLEED}
                y={-PLOT_CLIP_BLEED}
                width={model.geometry.plotWidth + PLOT_CLIP_BLEED * 2}
                height={model.geometry.plotHeight + PLOT_CLIP_BLEED * 2}
              />
            </clipPath>
          {/if}
          {#each model.yTicks as tick, index (tick)}
            {const tickY = $derived(
              model.geometry.plotHeight -
                ((tick - model.yDomain[0]) / (model.yDomain[1] - model.yDomain[0])) *
                  model.geometry.plotHeight,
            )}
            <line
              class="cinder-area-chart__gridline"
              x1="0"
              x2={model.geometry.plotWidth}
              y1={tickY}
              y2={tickY}
              aria-hidden="true"
            />
            <text
              class="cinder-area-chart__tick-label"
              x="-8"
              y={tickY}
              text-anchor="end"
              dominant-baseline="middle"
              >{formatNumericValue(tick, yAxis, undefined, { index })}</text
            >
          {/each}
          {#if yAxis?.label}
            <text
              class="cinder-area-chart__axis-title"
              x={-model.geometry.plotHeight / 2}
              y={-model.geometry.marginLeft + 12}
              text-anchor="middle"
              transform="rotate(-90)">{yAxis.label}</text
            >
          {/if}
          {#each model.xTicks as tick, tickIndex (tick.key)}
            <text
              class="cinder-area-chart__tick-label"
              x={tick.x}
              y={model.geometry.plotHeight + 20}
              transform={xAxis?.tickLabelRotation
                ? `rotate(${xAxis.tickLabelRotation} ${tick.x} ${model.geometry.plotHeight + 20})`
                : undefined}
              text-anchor={tickIndex === 0 && model.xTicks.length > 1 && tick.x <= 0.5
                ? 'start'
                : tickIndex === model.xTicks.length - 1 &&
                    model.xTicks.length > 1 &&
                    tick.x >= model.geometry.plotWidth - 0.5
                  ? 'end'
                  : 'middle'}>{tick.label}</text
            >
          {/each}
          {#if xAxis?.label}
            <text
              class="cinder-area-chart__axis-title"
              x={model.geometry.plotWidth / 2}
              y={model.geometry.plotHeight + model.geometry.marginBottom - 4}
              text-anchor="middle">{xAxis.label}</text
            >
          {/if}
          <!--
            The fill is a tint of the line's own hue, never a grey wash. Alpha-compositing a series
            colour over the surface loses chroma in proportion to the alpha: the old 0.42 to 0.08
            ramp left the lower area at OKLCH chroma 0.006 to 0.025 with its hue drifting up to 54
            degrees, which reads as grey. At 0.55 to 0.35 every default series keeps chroma of at
            least 0.045 at the bottom of its area and drifts at most 14 degrees, in both themes, on
            the page and on a raised surface, while the top of the fill stays at least 10 lightness
            points from the line so the line still reads at full strength.
          -->
          <defs>
            {#each model.normalizedSeries as item (item.id)}
              <linearGradient
                id={chartResourceId(rootId, 'gradient', item.id)}
                x1="0"
                x2="0"
                y1="0"
                y2="1"
              >
                <stop offset="0" stop-color={item.color} stop-opacity="0.55" />
                <stop offset="1" stop-color={item.color} stop-opacity="0.35" />
              </linearGradient>
            {/each}
          </defs>
          <!-- Series-specific rendering: filled area paths + stroke line paths. -->
          {#if mark}
            {#each model.normalizedSeries as item (item.id)}
              {#if !hiddenSeriesIds.includes(item.id)}
                {const sourceSeries = $derived(
                  series.find((candidate) => candidate.id === item.id),
                )}
                {#if sourceSeries}
                  {#if clipPath}
                    <g clip-path={clipPath}
                      >{@render mark({
                        series: sourceSeries,
                        points: item.points,
                        geometry: model.geometry,
                      })}</g
                    >
                  {:else}
                    {@render mark({
                      series: sourceSeries,
                      points: item.points,
                      geometry: model.geometry,
                    })}
                  {/if}
                {/if}
              {/if}
            {/each}
          {:else}
            <!-- Every fill paints before any line, so a later series' fill never covers an earlier
                 series' line where overlapping areas cross. -->
            {#each model.normalizedSeries as item (item.id)}
              {#if !hiddenSeriesIds.includes(item.id) && item.areaPath}
                <path
                  class="cinder-area-chart__area"
                  d={item.areaPath}
                  fill={`url(#${chartResourceId(rootId, 'gradient', item.id)})`}
                  clip-path={clipPath}
                  aria-hidden="true"
                  data-cinder-series={item.id}
                />
              {/if}
            {/each}
            {#each model.normalizedSeries as item (item.id)}
              {#if !hiddenSeriesIds.includes(item.id) && item.areaPath}
                <path
                  class="cinder-area-chart__line"
                  d={item.path}
                  stroke={item.color}
                  stroke-dasharray={dashBySeriesId.get(item.id)}
                  clip-path={clipPath}
                  aria-hidden="true"
                  data-cinder-series={item.id}
                />
              {/if}
            {/each}
          {/if}
          {#if interaction.activeTarget}
            <!-- Vertical crosshair — area charts always use a vertical indicator. -->
            <line
              class="cinder-area-chart__crosshair"
              x1={interaction.activeTarget.x}
              x2={interaction.activeTarget.x}
              y1="0"
              y2={model.geometry.plotHeight}
              aria-hidden="true"
            />
          {/if}
          {#if model.annotations.referenceLines.length > 0 || model.annotations.markers.length > 0}
            <ChartAnnotations
              annotations={model.annotations}
              geometry={model.geometry}
              {measureText}
              measurementElement={rootElement}
              {measurementVersion}
            />
          {/if}
          {#if scrubbing}
            {#if scrub.positions.length > 0}
              <ChartScrubber {scrub} geometry={model.geometry} {label} />
            {/if}
          {:else if model.targets.length > 0}
            <rect
              class="cinder-area-chart__hit-surface"
              role="presentation"
              width={model.geometry.plotWidth}
              height={model.geometry.plotHeight}
              onpointermove={(event) => interaction.activateByPointer(event, model.targets)}
              onpointerleave={() => interaction.clearPointerTarget()}
            />
            {#if keyboardEnabled}
              {#each model.targets as target (target.id)}
                <!-- Area charts use circle focus targets centered on the data point. -->
                <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (A data point takes focus so a keyboard reader reaches its value and tooltip; it does nothing when pressed, so it is an image, not a button.) -->
                <circle
                  class="cinder-area-chart__focus-target"
                  cx={target.x}
                  cy={target.y}
                  r="8"
                  tabindex="0"
                  role="img"
                  data-cinder-target-id={target.id}
                  data-cinder-series-id={target.seriesId}
                  data-cinder-focus-ring-active={pointFocusRing && focusRingTarget?.id === target.id
                    ? 'true'
                    : undefined}
                  aria-label={`${target.seriesLabel}, ${target.xLabel}, ${target.valueLabel}`}
                  aria-describedby={tooltip && interaction.activeTarget?.id === target.id
                    ? `${rootId}-tooltip`
                    : undefined}
                  onfocus={() => handleTargetFocus(target)}
                  onblur={handleTargetBlur}
                  onkeydown={handleTargetKeydown}
                />
              {/each}
            {/if}
          {/if}
          {#if pointFocusRing}
            <g class="cinder-area-chart__focus-ring-layer" aria-hidden="true">
              {#if pointFocusRing.kind === 'point'}
                <circle
                  class="cinder-area-chart__focus-ring-halo"
                  cx={pointFocusRing.cx}
                  cy={pointFocusRing.cy}
                  r={pointFocusRing.radius}
                />
                <circle
                  class="cinder-area-chart__focus-ring"
                  cx={pointFocusRing.cx}
                  cy={pointFocusRing.cy}
                  r={pointFocusRing.radius}
                />
                {#if pointFocusRing.connector && pointFocusRing.dot}
                  <path
                    class="cinder-area-chart__focus-ring-connector cinder-area-chart__focus-ring-halo"
                    d={`M ${pointFocusRing.connector.x1} ${pointFocusRing.connector.y1} L ${pointFocusRing.connector.x2} ${pointFocusRing.connector.y2}`}
                  />
                  <path
                    class="cinder-area-chart__focus-ring-connector cinder-area-chart__focus-ring"
                    d={`M ${pointFocusRing.connector.x1} ${pointFocusRing.connector.y1} L ${pointFocusRing.connector.x2} ${pointFocusRing.connector.y2}`}
                  />
                  <circle
                    class="cinder-area-chart__focus-ring-dot cinder-area-chart__focus-ring-halo"
                    cx={pointFocusRing.dot.cx}
                    cy={pointFocusRing.dot.cy}
                    r={pointFocusRing.dot.radius}
                  />
                  <circle
                    class="cinder-area-chart__focus-ring-dot cinder-area-chart__focus-ring"
                    cx={pointFocusRing.dot.cx}
                    cy={pointFocusRing.dot.cy}
                    r={pointFocusRing.dot.radius}
                  />
                {/if}
              {:else}
                <rect
                  class="cinder-area-chart__focus-ring-halo"
                  x={pointFocusRing.x}
                  y={pointFocusRing.y}
                  width={pointFocusRing.width}
                  height={pointFocusRing.height}
                  rx={pointFocusRing.radius}
                />
                <rect
                  class="cinder-area-chart__focus-ring"
                  x={pointFocusRing.x}
                  y={pointFocusRing.y}
                  width={pointFocusRing.width}
                  height={pointFocusRing.height}
                  rx={pointFocusRing.radius}
                />
              {/if}
            </g>
          {/if}
        </g>
      {/if}
    </svg>
    {#if tooltip}
      <ChartTooltip
        id={`${rootId}-tooltip`}
        target={scrubbing ? undefined : interaction.activeTarget}
        readout={sliderDrawn ? scrub.readout : undefined}
        geometry={model.geometry}
        targets={model.targets}
        content={tooltip}
      />
    {/if}
  </div>
  {#if guidanceId}<p id={guidanceId} class="cinder-sr-only">
      Use the data table to inspect this chart with a keyboard.
    </p>{/if}
  {#if hasDataTable}
    <ChartDataTable
      caption={formatDataTableCaption(
        dataTableCaption ?? label,
        model.tableRows.length,
        model.dataPointCount,
      )}
      headers={['Series', xAxis?.label ?? 'Category', 'Value']}
      rows={[
        ...model.tableRows.map((row) => ({
          id: row.id,
          header: row.seriesLabel,
          cells: [row.xLabel, row.valueLabel],
        })),
        ...model.annotations.rows.map((row) => ({
          id: row.id,
          header: row.header,
          cells: [row.xLabel, row.valueLabel],
        })),
      ]}
      visibilityClass={dataTableClass(dataTableVisibility)}
      describedBy={guidanceId}
    />
  {/if}
  {#if legendVisible(legendPosition, series.length) && legendPosition === 'bottom'}
    <div class="cinder-area-chart__legend" aria-label="Series">
      {#each series as item, index (item.id)}
        {#if series.length === 1}
          <!-- Hiding the only series would blank the chart, so it is a plain key, not a toggle. -->
          <div class="cinder-area-chart__legend-key">
            <span style:background={item.color ?? chartPaletteColor(index, model.theme.palette)}
            ></span>{item.label}
          </div>
        {:else}
          <button
            type="button"
            aria-pressed={!hiddenSeriesIds.includes(item.id)}
            onclick={() => (hiddenSeriesIds = interaction.toggleSeries(hiddenSeriesIds, item.id))}
            ><span style:background={item.color ?? chartPaletteColor(index, model.theme.palette)}
            ></span>{item.label}</button
          >
        {/if}
      {/each}
      {#if mode === 'stacked'}
        <small class="cinder-area-chart__legend-note"
          >Stacked: each band adds to the one below.</small
        >
      {/if}
    </div>
  {/if}
</figure>
