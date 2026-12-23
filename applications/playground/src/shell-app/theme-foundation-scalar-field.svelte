<script lang="ts">
  /*
   * The numeric field of a foundation editor (COR-489): dimension, duration, number and font
   * weight. The text stays exactly as typed, so partial input is visible while it is invalid;
   * dimensions and durations choose their unit inside the same field, and a slider (opacity, font
   * weight, unitless line height) always has this numeric field as its equivalent. One slider
   * gesture is one history transaction: the editor opens it on the first pointer or key press
   * and closes it on release.
   */
  import { Input, Slider } from '@lostgradient/cinder';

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
    /** Off in a shadow layer, whose fields are narrow and many: what they accept is said only when
        a value is refused. */
    hinted?: boolean;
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
    hinted = true,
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
  /** An iPhone's decimal keypad has no minus key, so a value that may be negative needs the other. */
  const signed = $derived((row.profile?.range?.min ?? -1) < 0);
  const problem = $derived(errors['amount'] ?? errors['unit']);
  // The range is said once: an error states it, so the hint steps aside while there is one.
  const description = $derived(
    problem === undefined && (units === null || hinted) ? profileHint(row.profile) : '',
  );

  function keydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      onenter();
    }
  }
</script>

<svelte:window onpointerup={ongesture.end} onpointercancel={ongesture.end} />

<div class="scalar">
  <div onkeydown={keydown} role="presentation">
    <Input
      id={`${idBase}-amount`}
      label={label(fields.kind === 'fontWeight' ? 'weight' : 'value')}
      inputmode={signed ? 'text' : 'decimal'}
      {...VERBATIM_FIELD}
      {disabled}
      {...description === '' ? {} : { description }}
      {...problem === undefined ? {} : { error: problem }}
      value={fields.amount}
      onValueChange={(amount) => onchange({ ...fields, amount })}
      {...units !== null && 'unit' in fields
        ? {
            units: units.map((unit) => ({ value: unit })),
            unit: fields.unit,
            unitLabel: label('unit'),
            onUnitChange: (unit: string) => onchange({ ...fields, unit }),
          }
        : {}}
    />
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
  .scalar {
    display: grid;
    gap: 8px;
    min-width: 0;
  }
</style>
