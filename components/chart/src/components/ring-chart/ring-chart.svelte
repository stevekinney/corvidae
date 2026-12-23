<script lang="ts" module>
  export type {
    RingChartGap,
    RingChartLegendPosition,
    RingChartProps,
    RingChartSchemaProps,
    RingChartSeries,
    RingChartSize,
    RingChartThickness,
  } from './ring-chart.types.ts';
</script>

<script lang="ts">
  import {
    assertUniqueSeriesIds,
    assertValidChartNumber,
    chartPaletteColor,
    dataTableClass,
    formatNumericValue,
    resolveChartTheme,
  } from '../../_internal/chart/chart-utilities.ts';
  import ChartDataTable from '../_internal/chart-data-table.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { RingChartGap, RingChartProps, RingChartThickness } from './ring-chart.types.ts';
  import './ring-chart.css';

  /** Stroke widths in the 200-unit viewBox. */
  const THICKNESS_UNITS: Record<RingChartThickness, number> = { thin: 8, regular: 14, thick: 20 };
  /** Spacing between rings in the 200-unit viewBox. */
  const GAP_UNITS: Record<RingChartGap, number> = { none: 0, sm: 4, md: 8 };
  /** Outer margin that keeps round caps inside the viewBox. */
  const OUTER_MARGIN = 4;
  /** Smallest hole radius that still holds the centre text. */
  const MINIMUM_HOLE_RADIUS = 24;
  const MINIMUM_THICKNESS = 2;

  let {
    label,
    description,
    series,
    max = 100,
    centerLabel,
    centerValue,
    size = 'md',
    thickness = 'regular',
    gap = 'sm',
    legendPosition = 'bottom',
    valueFormatter,
    dataTableCaption,
    dataTableVisibility = 'screen-reader-only',
    theme,
    class: className,
    ...rest
  }: RingChartProps = $props();

  const generatedId = $props.id();
  const descriptionId = $derived(description ? `${generatedId}-description` : undefined);
  const summaryId = $derived(`${generatedId}-summary`);

  const model = $derived.by(() => {
    assertUniqueSeriesIds('ring-chart', series);
    assertValidChartNumber('ring-chart', 'invalid-max', max, 'max');
    for (const item of series) {
      if (item.max !== undefined) {
        assertValidChartNumber('ring-chart', 'invalid-max', item.max, `series "${item.id}" max`);
      }
    }
    const palette = resolveChartTheme(theme).palette;
    const gapUnits = GAP_UNITS[gap];
    const count = series.length;
    const preferred = THICKNESS_UNITS[thickness];
    // Shrink the stroke, rather than throw, when the rings would not leave room for a hole.
    const fitted =
      count === 0
        ? preferred
        : Math.floor((100 - OUTER_MARGIN - MINIMUM_HOLE_RADIUS) / count) - gapUnits;
    const strokeWidth = Math.max(MINIMUM_THICKNESS, Math.min(preferred, fitted));

    const rings = series.map((item, index) => {
      const denominator = item.max ?? max;
      const value = Number.isFinite(item.value) && item.value > 0 ? item.value : 0;
      const fraction = Math.min(1, value / denominator);
      const context = { seriesId: item.id, seriesLabel: item.label, index };
      const percent = Math.round((value / denominator) * 100);
      return {
        item,
        radius: 100 - strokeWidth / 2 - OUTER_MARGIN - index * (strokeWidth + gapUnits),
        fraction,
        color: item.color ?? chartPaletteColor(index, palette),
        valueText: formatNumericValue(value, undefined, valueFormatter, context),
        maxText: formatNumericValue(denominator, undefined, valueFormatter, context),
        percent,
      };
    });

    const innermost = rings.at(-1);
    const holeRadius = innermost ? innermost.radius - strokeWidth / 2 : 100;
    const summary = [
      label,
      rings
        .map(
          (ring) => `${ring.item.label}: ${ring.valueText} of ${ring.maxText} (${ring.percent}%)`,
        )
        .join('; '),
    ]
      .filter(Boolean)
      .join('. ');

    return {
      rings,
      strokeWidth,
      summary,
      showCenter: holeRadius >= MINIMUM_HOLE_RADIUS,
    };
  });

  const centerValueY = $derived(centerLabel ? 96 : 108);
  const centerLabelY = $derived(centerValue ? 116 : 108);
  const describedBy = $derived([descriptionId, summaryId].filter(Boolean).join(' '));
</script>

<div {...rest} class={classNames('cinder-ring-chart', `cinder-ring-chart--${size}`, className)}>
  <figure class="cinder-ring-chart__figure" aria-label={label} aria-describedby={describedBy}>
    {#if description}
      <p id={descriptionId} class="cinder-ring-chart__description">{description}</p>
    {/if}
    <div
      class={classNames(
        'cinder-ring-chart__body',
        legendPosition === 'end' && 'cinder-ring-chart__body--legend-end',
      )}
    >
      <svg viewBox="0 0 200 200" role="img" aria-label={label}>
        {#each model.rings as ring (ring.item.id)}
          <g aria-hidden="true">
            <circle
              class="cinder-ring-chart__track"
              cx="100"
              cy="100"
              r={ring.radius}
              stroke-width={model.strokeWidth}
            />
            <circle
              class="cinder-ring-chart__ring"
              cx="100"
              cy="100"
              r={ring.radius}
              pathLength="1"
              stroke-width={model.strokeWidth}
              stroke-dasharray={`${ring.fraction} 1`}
              transform="rotate(-90 100 100)"
              style:stroke={ring.color}
              style:display={ring.fraction === 0 ? 'none' : undefined}
            />
          </g>
        {/each}
        {#if model.showCenter}
          {#if centerValue}
            <text
              x="100"
              y={centerValueY}
              text-anchor="middle"
              dominant-baseline="middle"
              class="cinder-ring-chart__value">{centerValue}</text
            >
          {/if}
          {#if centerLabel}
            <text
              x="100"
              y={centerLabelY}
              text-anchor="middle"
              dominant-baseline="middle"
              class="cinder-ring-chart__label">{centerLabel}</text
            >
          {/if}
        {/if}
      </svg>
      {#if legendPosition !== 'none' && model.rings.length > 0}
        <ul
          class="cinder-ring-chart__legend"
          aria-label="{label} legend"
          aria-hidden={dataTableVisibility !== 'hidden' ? 'true' : undefined}
        >
          {#each model.rings as ring (ring.item.id)}
            <li>
              <span class="cinder-ring-chart__legend-label">
                <span
                  class="cinder-ring-chart__legend-swatch"
                  aria-hidden="true"
                  style:background-color={ring.color}
                ></span>
                <span>{ring.item.label}</span>
              </span>
              <span class="cinder-ring-chart__legend-value"
                >{ring.valueText}<span class="cinder-ring-chart__legend-of"
                  >{` of ${ring.maxText}`}</span
                ></span
              >
            </li>
          {/each}
        </ul>
      {/if}
    </div>
    <p id={summaryId} class="cinder-sr-only">{model.summary}</p>
    {#if dataTableVisibility !== 'hidden'}
      <ChartDataTable
        caption={dataTableCaption ?? label}
        headers={['Series', 'Value', 'Maximum', 'Percent']}
        rows={model.rings.map((ring) => ({
          id: ring.item.id,
          header: ring.item.label,
          cells: [ring.valueText, ring.maxText, `${ring.percent}%`],
        }))}
        visibilityClass={dataTableClass(dataTableVisibility)}
      />
    {/if}
  </figure>
</div>
