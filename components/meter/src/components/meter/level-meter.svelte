<script lang="ts">
  import { untrack } from 'svelte';
  import Meter from './meter.svelte';
  import type { MeterLevel, MeterProps } from './meter.types.ts';

  interface Props {
    level: MeterLevel;
    min: number;
    max: number;
    size: MeterProps['size'];
    ariaLabel?: string;
    ariaLabelledby?: string;
    class?: string;
    attributes: Omit<MeterProps, 'level'>;
  }
  let {
    level,
    min,
    max,
    size,
    ariaLabel,
    ariaLabelledby,
    class: className,
    attributes,
  }: Props = $props();
  let reading = $state<{ value: number; peak: number; clipped: boolean }>();
  let stale = $state(false);
  const format = $derived(level.formatValue ?? String);
  const text = $derived(
    reading
      ? `${format(reading.value)}, peak ${format(reading.peak)}${reading.clipped ? ', clipped' : ''}${stale ? ', stale input' : ''}`
      : 'Waiting for input',
  );

  $effect(() => {
    const {
      subscribe,
      peakHoldMilliseconds = 1000,
      staleAfterMilliseconds = 250,
      clipAt = max,
    } = level;
    const lower = min;
    const upper = max;
    let expires = 0;
    let peak = lower;
    let clipped = false;
    let active = true;
    let staleTimer: ReturnType<typeof setTimeout> | undefined;
    reading = undefined;
    stale = false;
    const unsubscribe = untrack(() =>
      subscribe((sample) => {
        if (!active || !Number.isFinite(sample)) return;
        const now = performance.now();
        const value = Math.max(lower, Math.min(upper, sample));
        if (now >= expires || value >= peak) {
          peak = value;
          clipped = sample >= clipAt;
          expires = now + Math.max(0, peakHoldMilliseconds);
        }
        reading = { value, peak, clipped };
        stale = false;
        clearTimeout(staleTimer);
        staleTimer = setTimeout(
          () => {
            if (active) stale = true;
          },
          Math.max(0, staleAfterMilliseconds),
        );
      }),
    );
    return () => {
      active = false;
      clearTimeout(staleTimer);
      unsubscribe();
    };
  });
</script>

<div
  class="cinder-meter-level"
  data-cinder-stale={stale || undefined}
  data-cinder-clipped={reading?.clipped || undefined}
>
  <span class="cinder-meter-level__reading">{text}</span>
  {#if reading && !stale}
    <div class="cinder-meter-level__track">
      <Meter
        {...attributes}
        value={reading.value}
        {min}
        {max}
        {size}
        {ariaLabel}
        {ariaLabelledby}
        ariaValueText={text}
        class={className}
      />
      <span
        class="cinder-meter-level__marker"
        aria-hidden="true"
        style:inset-inline-start={`${((reading.peak - min) / (max - min)) * 100}%`}
      ></span>
    </div>
    <span class="cinder-meter-level__peak">Peak: {format(reading.peak)}</span>
  {:else}
    <span role="status" aria-label={ariaLabel} aria-labelledby={ariaLabelledby}
      >{stale ? 'Stale input' : 'Waiting for input'}</span
    >
  {/if}
</div>
