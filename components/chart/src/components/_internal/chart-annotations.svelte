<script lang="ts">
  import { separateLabels, type PlotLabel } from '../../_internal/chart/chart-annotation-labels.ts';
  import type { PlacedEndLabel } from '../../_internal/chart/chart-end-labels.ts';
  import { createChartLabelMeasure } from '../../_internal/chart/chart-layout.ts';
  import type { ChartAnnotations } from '../../_internal/chart/chart-model-utilities.ts';
  import type { ChartGeometry } from '../chart.types.ts';
  import './chart-annotations.css';

  let {
    annotations,
    geometry,
    endLabels = [],
    measureText,
    measurementElement,
    measurementVersion,
  }: {
    annotations: ChartAnnotations;
    geometry: ChartGeometry;
    /** Series end labels, which the annotation labels keep clear of. */
    endLabels?: PlacedEndLabel[];
    measureText: boolean;
    measurementElement: Element | undefined;
    measurementVersion: number;
  } = $props();

  /** Half a marker's diagonal, in pixels. */
  const MARKER_RADIUS = 6;
  /** How far a label stands in from an end of its reference line, in pixels. */
  const LINE_END_INSET = 4;

  const labels = $derived.by(() => {
    const lineLabels: PlotLabel[] = annotations.referenceLines.map((line) => ({
      key: line.key,
      text: line.label,
      x: line.labelX,
      y: line.labelY,
      anchor: line.labelAnchor,
      // A horizontal line can be named at either end.
      ...(line.direction === 'horizontal'
        ? {
            otherPlace:
              line.labelAnchor === 'end'
                ? { x: LINE_END_INSET, y: line.labelY, anchor: 'start' as const }
                : {
                    x: geometry.plotWidth - LINE_END_INSET,
                    y: line.labelY,
                    anchor: 'end' as const,
                  },
          }
        : {}),
    }));
    const markerLabels: PlotLabel[] = annotations.markers.map((marker) => ({
      key: marker.key,
      text: marker.label,
      x: marker.labelX,
      y: marker.labelY,
      anchor: marker.labelAnchor,
    }));
    return [...lineLabels, ...markerLabels];
  });

  const places = $derived.by(() => {
    // An end label is centred on its `labelY`; its baseline sits 4px lower.
    const fixed: PlotLabel[] = endLabels.map((label) => ({
      key: label.seriesId,
      text: label.label,
      x: label.labelX,
      y: label.labelY + 4,
      anchor: 'start',
    }));
    const widthOf = createChartLabelMeasure(
      [...labels, ...fixed].map((label) => label.text),
      { measureText, measurementElement, measurementVersion },
    );
    return separateLabels({
      labels,
      fixed,
      widthOf,
      top: -geometry.marginTop,
      bottom: geometry.plotHeight,
    });
  });
</script>

<!-- Drawn marks only: the data table lists every reference line and marker with its value. -->
<g class="cinder-chart-annotations" aria-hidden="true">
  {#each annotations.referenceLines as line (line.key)}
    {const horizontal = $derived(line.direction === 'horizontal')}
    <line
      class="cinder-chart-annotations__reference-line"
      data-cinder-line-style={line.lineStyle}
      x1={horizontal ? 0 : line.position}
      x2={horizontal ? geometry.plotWidth : line.position}
      y1={horizontal ? line.position : 0}
      y2={horizontal ? line.position : geometry.plotHeight}
      stroke-dasharray={line.lineStyle === 'dashed' ? '10 4' : undefined}
    />
  {/each}
  {#each annotations.markers as marker (marker.key)}
    <path
      class="cinder-chart-annotations__marker"
      d={`M${marker.x},${marker.y - MARKER_RADIUS}l${MARKER_RADIUS},${MARKER_RADIUS}l${-MARKER_RADIUS},${MARKER_RADIUS}l${-MARKER_RADIUS},${-MARKER_RADIUS}Z`}
      fill={marker.color}
    />
  {/each}
  {#each labels as label (label.key)}
    {const place = $derived(places.get(label.key)!)}
    <text class="cinder-chart-annotations__label" x={place.x} y={place.y} text-anchor={place.anchor}
      >{label.text}</text
    >
  {/each}
</g>
