<script lang="ts" module>
  export type { MappingRangeProps } from './mapping-range.types.ts';
</script>

<script lang="ts">
  import Input from '@lostgradient/input/components/input/input.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import TransferCurve from '../transfer-curve/transfer-curve.svelte';
  import type { MappingRangeProps } from './mapping-range.types.ts';
  import './mapping-range.css';
  let {
    start,
    end,
    minimum = 0,
    maximum = 1,
    unit = '',
    startLabel = 'Source minimum',
    endLabel = 'Source maximum',
    label = 'Continuous mapping',
    formatValue = String,
    onValueChange,
    children,
    disabled = false,
    class: className = '',
    ...rest
  }: MappingRangeProps = $props();
  const identifier = $props.id();
  function change(event: Event, endpoint: 'start' | 'end'): void {
    const input = event.currentTarget as HTMLInputElement;
    const value = input.valueAsNumber;
    if (
      disabled ||
      !Number.isFinite(minimum) ||
      !Number.isFinite(maximum) ||
      maximum <= minimum ||
      !Number.isFinite(value) ||
      !input.validity.valid ||
      value < minimum ||
      value > maximum
    )
      return;
    onValueChange?.({ start, end, [endpoint]: value });
  }
</script>

<fieldset {...rest} {disabled} class={classNames('cinder-mapping-range', className)}>
  <legend>{label}</legend>
  {@render children?.()}
  <Input
    id={`${identifier}-start`}
    label={startLabel}
    type="number"
    required
    step="any"
    min={minimum}
    max={maximum}
    value={String(start)}
    disabled={!!disabled}
    onchange={(event) => change(event, 'start')}
  />
  <Input
    id={`${identifier}-end`}
    label={endLabel}
    type="number"
    required
    step="any"
    min={minimum}
    max={maximum}
    value={String(end)}
    disabled={!!disabled}
    onchange={(event) => change(event, 'end')}
  />
  <TransferCurve {start} {end} {minimum} {maximum} {unit} {startLabel} {endLabel} {formatValue} />
</fieldset>
