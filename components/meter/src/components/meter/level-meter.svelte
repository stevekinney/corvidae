<script lang="ts">
  import { untrack } from 'svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { HTMLAttributes } from 'svelte/elements';
  import type { MeterLevel, MeterSize } from './meter.types.ts';

  interface Props {
    level: MeterLevel;
    min: number;
    max: number;
    size: MeterSize;
    ariaLabel?: string | undefined;
    ariaLabelledby?: string | undefined;
    class?: string | undefined;
    attributes: HTMLAttributes<HTMLDivElement>;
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
      ? `${format(reading.value)}, peak ${format(reading.peak)}${reading.clipped ? ', clipped' : ''}`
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
        if (now >= expires || sample >= peak) {
          peak = sample;
          clipped = sample >= clipAt;
          expires = now + Math.max(0, peakHoldMilliseconds);
        }
        reading = { value, peak: Math.max(lower, Math.min(upper, peak)), clipped };
        stale = false;
        clearTimeout(staleTimer);
        staleTimer = setTimeout(
          () => {
            if (!active) return;
            reading = undefined;
            peak = lower;
            clipped = false;
            expires = 0;
            stale = true;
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
  {#if reading}
    <span class="cinder-meter-level__reading">{text}</span>
    <div class="cinder-meter-level__track">
      <div
        {...attributes}
        class={classNames('cinder-meter', className)}
        role="meter"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledby}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={reading.value}
        aria-valuetext={text}
        data-cinder-size={size}
        data-value={reading.value}
        data-min={min}
        data-max={max}
      >
        <div class="cinder-meter__track">
          <div
            class="cinder-meter__fill"
            style:--_cinder-meter-progress={(reading.value - min) / (max - min)}
          ></div>
        </div>
      </div>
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
