<script lang="ts">
  import type { PlacedEndLabel } from '../../_internal/chart/chart-end-labels.ts';
  import './chart-end-labels.css';

  let { labels }: { labels: PlacedEndLabel[] } = $props();
</script>

<!-- The legend and the data table already name every series. -->
<g class="cinder-chart-end-labels" aria-hidden="true">
  {#each labels as item (item.seriesId)}
    {#if item.moved}
      <path
        class="cinder-chart-end-labels__leader"
        d={`M${item.x},${item.y}L${item.labelX - 3},${item.labelY}`}
        stroke={item.color}
        stroke-dasharray={item.dash}
        data-cinder-series={item.seriesId}
      />
    {/if}
    <text
      class="cinder-chart-end-labels__label"
      x={item.labelX}
      y={item.labelY}
      dominant-baseline="middle"
      data-cinder-series={item.seriesId}
      >{#if item.label !== item.fullLabel}<title>{item.fullLabel}</title>{/if}{item.label}</text
    >
  {/each}
</g>
