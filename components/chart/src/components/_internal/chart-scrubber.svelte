<script lang="ts">
  import { untrack } from 'svelte';
  import type { ChartScrub } from '../../_internal/chart/chart-scrub.svelte.ts';
  import type { ChartGeometry } from '../chart.types.ts';
  import './chart-scrubber.css';

  let {
    scrub,
    geometry,
    label,
  }: {
    scrub: ChartScrub;
    geometry: ChartGeometry;
    /** The slider's accessible name. */
    label: string;
  } = $props();

  $effect(() => {
    void scrub.selectedKey;
    untrack(() => scrub.followSelection());
  });

  function moveToPointer(event: MouseEvent): void {
    if (!(event.currentTarget instanceof SVGRectElement)) return;
    scrub.moveToPixel(event.clientX - event.currentTarget.getBoundingClientRect().left);
  }
</script>

{#if scrub.selectionMarker}
  <line
    class="cinder-chart-scrubber__selection"
    x1={scrub.selectionMarker.x}
    x2={scrub.selectionMarker.x}
    y1="0"
    y2={geometry.plotHeight}
    aria-hidden="true"
  />
{/if}
{#if scrub.crosshair}
  <line
    class="cinder-chart-scrubber__crosshair"
    x1={scrub.crosshair.x}
    x2={scrub.crosshair.x}
    y1="0"
    y2={geometry.plotHeight}
    aria-hidden="true"
  />
  {#each scrub.dots as dot (dot.id)}
    <circle
      class="cinder-chart-scrubber__dot"
      cx={dot.x}
      cy={dot.y}
      r="4.5"
      fill={dot.color}
      aria-hidden="true"
    />
  {/each}
{/if}
<rect
  class="cinder-chart-scrubber__surface"
  role="slider"
  tabindex="0"
  aria-label={label}
  aria-orientation="horizontal"
  aria-valuemin="0"
  aria-valuemax={scrub.positions.length - 1}
  aria-valuenow={scrub.index}
  aria-valuetext={scrub.valueText}
  width={geometry.plotWidth}
  height={geometry.plotHeight}
  onfocus={() => scrub.focus()}
  onblur={() => scrub.leave()}
  onkeydown={(event) => scrub.keydown(event)}
  onpointermove={moveToPointer}
  onpointerleave={() => scrub.leave()}
  onclick={(event) => {
    moveToPointer(event);
    scrub.select();
  }}
/>
