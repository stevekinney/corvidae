<script lang="ts" module>
  export type { DotPlotProps, DotPlotSchemaProps } from './dot-plot.types.ts';
</script>

<script lang="ts">
  import { ChartInteraction } from '../../_internal/chart/chart-interaction.svelte.ts';
  import {
    assertValidNonNegativeInteger,
    chartPaletteColor,
    dataTableClass,
    legendVisible,
  } from '../../_internal/chart/chart-model-utilities.ts';
  import {
    createDotPlotModel,
    DOT_DIAMETER,
    MARKER_WIDTH,
  } from '../../_internal/chart/dot-plot-model.ts';
  import ChartDataTable from '../_internal/chart-data-table.svelte';
  import ChartState from '../_chart-state/chart-state.svelte';
  import ChartTooltip from '../_internal/chart-tooltip.svelte';
  import { scrollEdgeFade } from '@lostgradient/foundation/utilities/attachments.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { DotPlotProps } from './dot-plot.types.ts';
  import '@lostgradient/foundation/components/_scroll-edge-fade.css';
  import './dot-plot.css';

  /** Half the length of an interval's end cap, in pixels. */
  const CAP = 5;
  /** How far a limit marker reaches into the plot from the edge its point touches. */
  const MARKER_DEPTH = 8;

  let {
    label,
    description,
    categories,
    series,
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
    tooltip = true,
    class: customClassName,
    empty,
    loadingContent,
    id,
    ...rest
  }: DotPlotProps = $props();

  const generatedId = $props.id();
  const rootId = $derived(id ?? generatedId);
  const descriptionId = $derived(description ? `${rootId}-description` : undefined);

  const interaction = new ChartInteraction({ pointerAxis: 'xy' });

  let rootElement = $state<HTMLElement>();
  let plotElement = $state<HTMLElement>();

  $effect(() => {
    if (!plotElement) return;
    return interaction.observeResize(plotElement);
  });

  const model = $derived(
    createDotPlotModel({
      categories,
      series,
      hiddenSeriesIds,
      width: interaction.measuredWidth,
      height,
      xAxis,
      yAxis,
      theme,
    }),
  );
  /** A limit marker's target sits at its tip, so its focus ring is drawn around the triangle. */
  function ringOffset(targetId: string): string | undefined {
    const edge = model.markers.find((marker) => marker.id === targetId)?.edge;
    if (!edge) return undefined;
    return `0 ${edge === 'above' ? MARKER_DEPTH / 2 : -MARKER_DEPTH / 2}px`;
  }

  // The model's positions are percentages, so the server's HTML fits any width. The pointer and
  // the readout work in pixels of the measured plot.
  const targets = $derived(
    model.targets.map((target) => ({
      ...target,
      x: (target.x / 100) * interaction.measuredWidth,
      y: (target.y / 100) * height,
    })),
  );
  const geometry = $derived({
    plotWidth: interaction.measuredWidth,
    plotHeight: height,
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
  });
  const keyboardEnabled = $derived(
    targets.length > 0 && targets.length <= maximumInteractivePoints,
  );
  const hasDataTable = $derived(dataTableVisibility !== 'hidden');
  const guidanceId = $derived(
    !keyboardEnabled && hasDataTable && targets.length > 0 ? `${rootId}-table-guidance` : undefined,
  );

  $effect(() => {
    assertValidNonNegativeInteger(
      'dot-plot',
      'invalid-maximum-interactive-points',
      maximumInteractivePoints,
      'maximumInteractivePoints',
    );
  });

  $effect(() => {
    interaction.clearStaleTargets(loading, model.empty, targets);
  });

  function handleTargetKeydown(event: KeyboardEvent): void {
    interaction.activateByKeyboard(event, rootElement!, targets, keyboardEnabled);
  }
</script>

{#snippet legend()}
  <div class="cinder-dot-plot__legend" aria-label="Series">
    {#each series as item, index (item.id)}
      <button
        type="button"
        aria-pressed={!hiddenSeriesIds.includes(item.id)}
        onclick={() => (hiddenSeriesIds = interaction.toggleSeries(hiddenSeriesIds, item.id))}
        ><span
          class="cinder-dot-plot__swatch"
          style:background={item.color ?? chartPaletteColor(index, model.theme.palette)}
        ></span>{item.label}</button
      >
    {/each}
  </div>
{/snippet}

<figure
  {...rest}
  bind:this={rootElement}
  id={rootId}
  class={classNames('cinder-dot-plot', customClassName)}
  style:--_cinder-chart-foreground={model.theme.foreground}
  style:--_cinder-chart-muted={model.theme.muted}
  style:--_cinder-chart-grid={model.theme.grid}
  style:--_cinder-chart-background={model.theme.background}
  aria-label={label}
  aria-describedby={descriptionId}
  aria-busy={loading || undefined}
>
  {#if description}<p id={descriptionId} class="cinder-dot-plot__description">
      {description}
    </p>{/if}
  {#if legendVisible(legendPosition, series.length) && legendPosition === 'top'}
    {@render legend()}
  {/if}
  {#if loading || model.empty}
    <div class="cinder-dot-plot__state" style:height="{height}px">
      {#if loading}
        <ChartState kind="loading" message="Loading chart…" content={loadingContent} />
      {:else}
        <ChartState kind="empty" message="No chart data" content={empty} />
      {/if}
    </div>
  {:else}
    {#if yAxis?.label}<div class="cinder-dot-plot__axis-title cinder-dot-plot__axis-title--y">
        <bdi>{yAxis.label}</bdi>
      </div>{/if}
    <div class="cinder-dot-plot__frame">
      <div class="cinder-dot-plot__values" style:height="{height}px" aria-hidden="true">
        {#each model.ticks as tick (tick.value)}
          <!-- The unseen copy sizes the column; the placed one is read. -->
          <span class="cinder-dot-plot__value-sizer">{tick.label}</span>
          <span class="cinder-dot-plot__value" style:top="{tick.y}%">{tick.label}</span>
        {/each}
      </div>
      <!-- svelte-ignore a11y_no_noninteractive_tabindex (With no focus targets, the scrolled plot needs a tab stop for a keyboard to reach its far categories.) -->
      <div
        class="cinder-dot-plot__scroller"
        role="group"
        dir="ltr"
        {@attach scrollEdgeFade('inline')}
        aria-label={`${label} plot`}
        tabindex={keyboardEnabled ? undefined : 0}
      >
        <div
          class="cinder-dot-plot__content"
          style:--_cinder-dot-plot-categories={categories.length}
        >
          <div class="cinder-dot-plot__plot" bind:this={plotElement} style:height="{height}px">
            <svg width="100%" height="100%">
              <g aria-hidden="true">
                {#each model.ticks as tick (tick.value)}
                  <line
                    class="cinder-dot-plot__grid-line"
                    x1="0"
                    x2="100%"
                    y1={`${tick.y}%`}
                    y2={`${tick.y}%`}
                  />
                {/each}
                {#each model.links as link (link.id)}
                  <line
                    class="cinder-dot-plot__link"
                    data-cinder-series={link.seriesId}
                    stroke={link.color}
                    x1={`${link.x1}%`}
                    y1={`${link.y1}%`}
                    x2={`${link.x2}%`}
                    y2={`${link.y2}%`}
                  />
                {/each}
                {#each model.intervals as interval (interval.id)}
                  <g
                    class="cinder-dot-plot__estimate"
                    data-cinder-series={interval.seriesId}
                    data-cinder-category={interval.category}
                  >
                    <line
                      class="cinder-dot-plot__interval"
                      stroke={interval.color}
                      x1={`${interval.x}%`}
                      x2={`${interval.x}%`}
                      y1={`${interval.lowY}%`}
                      y2={`${interval.highY}%`}
                    />
                    {#each [{ end: 'low', y: interval.lowY, cut: interval.lowCut, side: 'below', tail: -CAP }, { end: 'high', y: interval.highY, cut: interval.highCut, side: 'above', tail: CAP }] as cap (cap.end)}
                      {#if cap.cut}
                        <!-- An open chevron says the interval goes on. Where the value itself is off
                             that side, its own marker stands there. -->
                        {#if interval.edge !== cap.side}
                          <svg x={`${interval.x}%`} y={`${cap.y}%`} overflow="visible">
                            <path
                              class="cinder-dot-plot__cut"
                              data-cinder-end={cap.end}
                              stroke={interval.color}
                              d={`M${-CAP} ${cap.tail} L0 0 L${CAP} ${cap.tail}`}
                            />
                          </svg>
                        {/if}
                      {:else}
                        <!-- A nested viewport puts a cap of pixel length at a percentage. -->
                        <svg x={`${interval.x}%`} y={`${cap.y}%`} overflow="visible">
                          <line
                            class="cinder-dot-plot__cap"
                            stroke={interval.color}
                            x1={-CAP}
                            x2={CAP}
                            y1="0"
                            y2="0"
                          />
                        </svg>
                      {/if}
                    {/each}
                    {#if interval.y !== null}
                      <circle
                        class="cinder-dot-plot__point"
                        fill={interval.color}
                        cx={`${interval.x}%`}
                        cy={`${interval.y}%`}
                        r={DOT_DIAMETER / 2 + 2}
                        data-cinder-active={interaction.activeTarget?.id === interval.id
                          ? ''
                          : undefined}
                      />
                    {/if}
                  </g>
                {/each}
                {#each model.dots as dot (dot.id)}
                  <circle
                    class="cinder-dot-plot__dot"
                    data-cinder-series={dot.seriesId}
                    data-cinder-category={dot.category}
                    data-cinder-active={interaction.activeTarget?.id === dot.id ? '' : undefined}
                    fill={dot.color}
                    cx={`${dot.x}%`}
                    cy={`${dot.y}%`}
                    r={DOT_DIAMETER / 2}
                  />
                {/each}
                {#each model.markers as marker (marker.id)}
                  <!-- A nested viewport puts a shape of pixel size at a percentage. -->
                  <svg x={`${marker.x}%`} y={`${marker.y}%`} overflow="visible">
                    <path
                      class="cinder-dot-plot__marker"
                      data-cinder-series={marker.seriesId}
                      data-cinder-category={marker.category}
                      data-cinder-edge={marker.edge}
                      data-cinder-active={interaction.activeTarget?.id === marker.id
                        ? ''
                        : undefined}
                      fill={marker.color}
                      d={`M0 0 L${MARKER_WIDTH / 2} ${marker.edge === 'above' ? MARKER_DEPTH : -MARKER_DEPTH} H${-MARKER_WIDTH / 2} Z`}
                    />
                  </svg>
                {/each}
              </g>
              <rect
                class="cinder-dot-plot__hit-surface"
                role="presentation"
                width="100%"
                height="100%"
                onpointermove={(event) => interaction.activateByPointer(event, targets)}
                onpointerleave={() => interaction.clearPointerTarget()}
              />
              {#if keyboardEnabled}
                {#each model.targets as target, index (target.id)}
                  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (A data point takes focus so a keyboard reader reaches its value and tooltip; it does nothing when pressed, so it is an image, not a button.) -->
                  <circle
                    class="cinder-dot-plot__focus-target"
                    cx={`${target.x}%`}
                    cy={`${target.y}%`}
                    r={DOT_DIAMETER}
                    style:translate={ringOffset(target.id)}
                    tabindex="0"
                    role="img"
                    data-cinder-target-id={target.id}
                    aria-label={`${target.seriesLabel}, ${target.xLabel}, ${target.valueLabel}`}
                    aria-describedby={tooltip && interaction.activeTarget?.id === target.id
                      ? `${rootId}-tooltip`
                      : undefined}
                    onfocus={() => (interaction.focusedTarget = targets[index])}
                    onblur={() => (interaction.focusedTarget = undefined)}
                    onkeydown={handleTargetKeydown}
                  />
                {/each}
              {/if}
            </svg>
            {#if tooltip}
              <ChartTooltip
                id={`${rootId}-tooltip`}
                target={interaction.activeTarget}
                {geometry}
                content={tooltip}
                pointerPassesThrough
              />
            {/if}
          </div>
          <div class="cinder-dot-plot__categories">
            {#each categories as category (category)}
              <!-- The cell draws the name unseen at its longest word, which sizes every column. -->
              <span class="cinder-dot-plot__category-cell" data-cinder-name={category}>
                <span class="cinder-dot-plot__category" dir="auto">{category}</span>
              </span>
            {/each}
          </div>
          {#if xAxis?.label}
            <div class="cinder-dot-plot__axis-title cinder-dot-plot__axis-title--x">
              {xAxis.label}
            </div>
          {/if}
        </div>
      </div>
    </div>
  {/if}
  {#if guidanceId}<p id={guidanceId} class="cinder-sr-only">
      Use the data table to inspect this chart with a keyboard.
    </p>{/if}
  {#if hasDataTable}
    <ChartDataTable
      caption={dataTableCaption ?? label}
      headers={['Category', 'Series', 'Value']}
      rows={model.rows.map((row) => ({
        id: row.id,
        header: row.category,
        cells: [row.seriesLabel, row.valueLabel],
      }))}
      visibilityClass={dataTableClass(dataTableVisibility)}
      describedBy={guidanceId}
    />
  {/if}
  {#if legendVisible(legendPosition, series.length) && legendPosition === 'bottom'}
    {@render legend()}
  {/if}
</figure>
