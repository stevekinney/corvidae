<script lang="ts" module>
  export type { TransferCurveProps } from './transfer-curve.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { TransferCurveProps } from './transfer-curve.types.ts';
  import './transfer-curve.css';
  let {
    start,
    end,
    minimum = 0,
    maximum = 1,
    unit = '',
    startLabel = 'Source minimum',
    endLabel = 'Source maximum',
    label = 'Transfer curve',
    formatValue = String,
    class: className = '',
    ...rest
  }: TransferCurveProps = $props();
  const identifier = $props.id();
  const valid = $derived(
    [start, end, minimum, maximum].every(Number.isFinite) &&
      maximum > minimum &&
      start >= minimum &&
      start <= maximum &&
      end >= minimum &&
      end <= maximum,
  );
  const midpoint = $derived(start / 2 + end / 2);
  const direction = $derived(
    start > end ? 'Reversed sweep' : start < end ? 'Forward sweep' : 'Flat',
  );
  const yStart = $derived(94 - ((start - minimum) / (maximum - minimum)) * 78);
  const yEnd = $derived(94 - ((end - minimum) / (maximum - minimum)) * 78);
  const display = (value: number) => `${formatValue(value)}${unit ? ` ${unit}` : ''}`;
</script>

<figure
  {...rest}
  class={classNames('cinder-transfer-curve', className)}
  aria-labelledby={`${identifier}-title`}
>
  <figcaption id={`${identifier}-title`}>{label}</figcaption>
  {#if valid}
    <svg
      viewBox="0 0 220 112"
      role="img"
      aria-labelledby={`${identifier}-title ${identifier}-summary`}
    >
      <path class="cinder-transfer-curve__grid" d="M16 16V94H204M16 55H204" />
      <path class="cinder-transfer-curve__line" d={`M16 ${yStart} L204 ${yEnd}`} />
      <circle cx="16" cy={yStart} r="4" /><circle cx="204" cy={yEnd} r="4" />
      <text x="16" y="108">0%</text><text x="204" y="108" text-anchor="end">100%</text>
    </svg>
    <p id={`${identifier}-summary`}>
      <strong>{direction}</strong>
      <span>{startLabel} {display(start)}</span>
      <span>Halfway {display(midpoint)}</span>
      <span>{endLabel} {display(end)}</span>
    </p>
  {:else}
    <p>Transfer curve unavailable. Enter two values within the available range.</p>
  {/if}
</figure>
