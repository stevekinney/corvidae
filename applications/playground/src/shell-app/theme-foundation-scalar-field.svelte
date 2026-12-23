<script lang="ts">
  /*
   * The numeric field of a foundation editor (COR-489): dimension, duration, number and font
   * weight. The text stays exactly as typed, so partial input is visible while it is invalid;
   * a unit select sits beside it for dimensions and durations, and a slider (opacity, font
   * weight, unitless line height) always has this numeric field as its equivalent. One slider
   * gesture is one history transaction: the editor opens it on the first pointer or key press
   * and closes it on release.
   */
  import { Input, Select, Slider } from '@lostgradient/cinder';

  import type { CatalogueRow } from './theme-builder-catalogue.ts';
  import {
    parseNumberText,
    profileHint,
    sliderSpecFor,
    UNITS,
    type FieldErrors,
    type FoundationFields,
  } from './theme-foundation-values.ts';
  import { VERBATIM_FIELD } from './theme-token-edit.ts';

  type Scalar = Extract<FoundationFields, { amount: string }>;

  type Props = {
    row: CatalogueRow;
    fields: Scalar;
    errors: FieldErrors;
    idBase: string;
    label: (part: string) => string;
    disabled: boolean;
    /** Off where the number's own label names the pair, as in a shadow layer. */
    unitLabelVisible?: boolean;
    onchange: (next: Scalar) => void;
    onslide: (amount: string) => void;
    ongesture: { begin: () => void; end: () => void };
    onenter: () => void;
  };
  let {
    row,
    fields,
    errors,
    idBase,
    label,
    disabled,
    unitLabelVisible = true,
    onchange,
    onslide,
    ongesture,
    onenter,
  }: Props = $props();

  const slider = $derived(sliderSpecFor(row));
  const numeric = $derived(parseNumberText(fields.amount));
  const units = $derived.by(() => {
    if (fields.kind !== 'dimension' && fields.kind !== 'duration') return null;
    const known = UNITS[fields.kind];
    return known.includes(fields.unit) ? known : [...known, fields.unit];
  });
  // The range is said once: an error states it, so the hint steps aside while there is one.
  const description = $derived(errors['amount'] === undefined ? profileHint(row.profile) : '');

  function keydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      onenter();
    }
  }
</script>

<svelte:window onpointerup={ongesture.end} onpointercancel={ongesture.end} />

<div class="scalar">
  <div
    class="scalar__inputs"
    class:scalar__inputs--unit={units !== null}
    onkeydown={keydown}
    role="presentation"
  >
    <Input
      id={`${idBase}-amount`}
      label={label(fields.kind === 'fontWeight' ? 'weight' : 'value')}
      inputmode="decimal"
      {...VERBATIM_FIELD}
      {disabled}
      {...description === '' ? {} : { description }}
      {...errors['amount'] === undefined ? {} : { error: errors['amount'] }}
      value={fields.amount}
      onValueChange={(amount) => onchange({ ...fields, amount })}
    />
    {#if units !== null && (fields.kind === 'dimension' || fields.kind === 'duration')}
      <Select
        id={`${idBase}-unit`}
        label={label('unit')}
        labelVisible={unitLabelVisible}
        options={units.map((unit) => ({ value: unit, label: unit }))}
        value={fields.unit}
        {disabled}
        {...errors['unit'] === undefined ? {} : { error: errors['unit'] }}
        onchange={(event) => onchange({ ...fields, unit: event.currentTarget.value })}
      />
    {/if}
  </div>
  {#if slider !== null && numeric !== undefined}
    <div
      class="scalar__slider"
      role="presentation"
      onpointerdowncapture={ongesture.begin}
      onkeydowncapture={ongesture.begin}
      onkeyup={ongesture.end}
      onfocusout={ongesture.end}
    >
      <Slider
        label={label('slider')}
        min={slider.min}
        max={slider.max}
        step={slider.step}
        value={Math.min(slider.max, Math.max(slider.min, numeric))}
        {disabled}
        onValueChange={(next) => onslide(String(next))}
      />
    </div>
  {/if}
</div>

<style>
  .scalar,
  .scalar__inputs {
    display: grid;
    gap: 8px;
    min-width: 0;
  }
  /* A number and its unit are one value, so they share a row at every width. A hidden unit label
     leaves the select at the number's height, under the number's label. */
  .scalar__inputs--unit {
    grid-template-columns: minmax(0, 1fr) minmax(4.5rem, 6rem);
    align-items: start;
  }
  /* On a touch screen Cinder draws a field taller than a select; beside each other they match. */
  .scalar__inputs--unit :global(select.cinder-select) {
    min-block-size: var(--cinder-control-height-md);
  }
  .scalar__inputs--unit > :global(:has(label.cinder-sr-only)) {
    margin-block-start: calc(1lh + var(--cinder-space-1));
  }
</style>
