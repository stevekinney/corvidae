<script lang="ts">
  import type { Component } from 'svelte';
  import type { ChartCartesianSeries, ChartXValue } from '../../components/chart.types.ts';

  let {
    chart: Chart,
    series,
  }: {
    chart: Component<
      {
        label: string;
        series: ChartCartesianSeries[];
        interactionMode: 'scrub';
        selectedX?: ChartXValue | undefined;
      },
      {},
      'hiddenSeriesIds' | 'selectedX'
    >;
    series: ChartCartesianSeries[];
  } = $props();

  let selectedX = $state<ChartXValue>();
</script>

<Chart label="Trends" {series} interactionMode="scrub" bind:selectedX />
<output data-bound>{selectedX ?? 'none'}</output>
