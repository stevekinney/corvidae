<script lang="ts">
  import type { ChartAnnotations } from '../../_internal/chart/chart-model-utilities.ts';
  import type { ChartGeometry } from '../chart.types.ts';
  import './chart-annotations.css';

  let { annotations, geometry }: { annotations: ChartAnnotations; geometry: ChartGeometry } =
    $props();

  /** Half a marker's diagonal, in pixels. */
  const MARKER_RADIUS = 6;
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
  {#each annotations.referenceLines as line (line.key)}
    <text
      class="cinder-chart-annotations__label"
      x={line.labelX}
      y={line.labelY}
      text-anchor={line.labelAnchor}>{line.label}</text
    >
  {/each}
  {#each annotations.markers as marker (marker.key)}
    <text
      class="cinder-chart-annotations__label"
      x={marker.x}
      y={marker.labelY}
      text-anchor={marker.labelAnchor}>{marker.label}</text
    >
  {/each}
</g>
