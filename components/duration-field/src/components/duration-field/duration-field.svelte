<script lang="ts" module>
  export type { DurationFieldProps } from './duration-field.types.ts';
  export type { DurationUnit } from './duration-units.ts';
</script>

<script lang="ts">
  import type { FormFieldContext } from '@lostgradient/foundation/_internal/form-field-context.ts';
  import FormFieldProvider from '@lostgradient/foundation/_internal/form-field-provider.svelte';
  import {
    getLocaleContext,
    resolveLocale,
  } from '@lostgradient/foundation/_internal/locale-context.ts';
  import {
    isEdited,
    reportsEarlyAnswers,
    serverField,
  } from '@lostgradient/foundation/_internal/server-field.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { parseLocaleNumber } from '@lostgradient/foundation/utilities/parse-locale-number.ts';
  import { onMount, untrack } from 'svelte';
  import NumberInput from '@lostgradient/number-input/components/number-input/number-input.svelte';
  import Select from '@lostgradient/select/components/select/select.svelte';
  import type { DurationFieldProps } from './duration-field.types.ts';
  import {
    DURATION_UNITS,
    durationUnitFor,
    fromMilliseconds,
    toMilliseconds,
  } from './duration-units.ts';
  import './duration-field.css';

  let {
    id,
    value = $bindable(null),
    onValueChange,
    label,
    description,
    placeholder,
    error,
    required = false,
    disabled = false,
    name,
    integer = false,
    units = DURATION_UNITS,
    unit = $bindable(),
    unitSelectable = true,
    commitWhileTyping = false,
    size,
    onblur,
    class: className,
  }: DurationFieldProps = $props();

  // The unit is how the number is shown, not part of the value, so it lives and dies with the
  // control. It starts as the largest unit that shows the stored value as a whole number.
  // svelte-ignore state_referenced_locally
  let shownUnit = $state(unit ?? durationUnitFor(value, units));

  // A number typed or a unit chosen in the server's HTML, before this hydrated, becomes `value` and
  // `unit`. Nobody committed anything, so `onValueChange` is not called, unless a form around the
  // field keeps its own model and asked for it.
  const reports = reportsEarlyAnswers();
  let taken = false;
  /** Text entered since the last report. */
  let typed = false;
  const fieldKey = $props.id();
  const localeContext = getLocaleContext();
  const served = serverField(fieldKey);
  const servedNumber = served?.querySelector<HTMLInputElement>('input.cinder-number-input__input');
  const servedUnit = served?.querySelector('select');
  const unitEdited = !!servedUnit && isEdited(servedUnit);
  if (servedNumber && (unitEdited || isEdited(servedNumber))) {
    untrack(() => {
      // Read before the unit changes: the server showed this number in the unit it was rendered in.
      const number = isEdited(servedNumber)
        ? readServedNumber(servedNumber.value.trim())
        : value === null || value === undefined
          ? null
          : fromMilliseconds(value, shownUnit, units);
      if (servedUnit && unitEdited) {
        shownUnit = servedUnit.value;
        unit = shownUnit;
      }
      if (isEdited(servedNumber)) {
        value = number === null ? null : toMilliseconds(number, shownUnit, integer, units);
      }
      taken = true;
    });
  }

  onMount(() => {
    if (reports && taken) onValueChange?.(value ?? null);
  });

  function readServedNumber(text: string): number | null {
    if (text === '') return null;
    // The locale the number input inside this field reads with before it mounts.
    const result = name ? undefined : parseLocaleNumber(text, resolveLocale(localeContext?.locale));
    const number = result?.status === 'valid' ? result.value : Number(text);
    return Number.isFinite(number) ? number : null;
  }

  // The last value this control sent up. A `value` that differs from it was replaced from outside
  // (Edit as JSON), so the unit is chosen again for it; a `value` that matches is our own edit
  // coming back, which must keep the unit the person picked.
  // svelte-ignore state_referenced_locally
  let lastSent: number | null | undefined = value;

  $effect.pre(() => {
    if (value === lastSent) return;
    lastSent = value;
    shownUnit = durationUnitFor(value, units);
    unit = shownUnit;
  });

  $effect.pre(() => {
    if (unit !== undefined && unit !== shownUnit) shownUnit = unit;
  });

  const activeUnit = $derived(units.find((candidate) => candidate.value === shownUnit) ?? units[0]);
  const shown = $derived(
    value === undefined || value === null ? null : fromMilliseconds(value, shownUnit, units),
  );

  // Inside a FormField or SettingRow the select must not read the outer field's id and error, so
  // it gets a context of its own.
  const unitContext: FormFieldContext = {
    get controlId() {
      return `${id}-unit`;
    },
    labelId: undefined,
    describedBy: undefined,
    descriptionId: undefined,
    warningId: undefined,
    managedId: undefined,
    errorId: undefined,
    invalid: undefined,
    required: false,
    get disabled() {
      return disabled;
    },
  };
</script>

<div
  class={classNames('cinder-duration-field', className)}
  data-cinder-fixed-unit={unitSelectable ? undefined : ''}
  data-cinder-adopt={fieldKey}
  data-cinder-takes-early-input={reports ? '' : undefined}
  oninputcapture={() => (typed = true)}
>
  <NumberInput
    {id}
    {...label !== undefined ? { label } : {}}
    {...description !== undefined ? { description } : {}}
    {...placeholder !== undefined ? { placeholder } : {}}
    {...error !== undefined ? { error } : {}}
    {...name !== undefined ? { name } : {}}
    {...onblur !== undefined ? { onblur } : {}}
    {...size !== undefined ? { size } : {}}
    {...unitSelectable ? {} : { adornment: activeUnit?.name ?? activeUnit?.label ?? '' }}
    {commitWhileTyping}
    {required}
    {disabled}
    value={shown}
    onValueChange={(next) => {
      const milliseconds = next === null ? null : toMilliseconds(next, shownUnit, integer, units);
      // A form around the field keeps what was typed as its draft until it hears a number back,
      // the same time or not. Elsewhere, the same time is no news.
      if (milliseconds === value && !(reports && typed)) return;
      typed = false;
      lastSent = milliseconds;
      value = milliseconds;
      onValueChange?.(milliseconds);
    }}
  />
  {#if unitSelectable}
    <FormFieldProvider context={unitContext}>
      <Select
        id={`${id}-unit`}
        label={label ? `${label} unit` : 'Unit'}
        labelVisible={false}
        {...size !== undefined ? { size } : {}}
        {disabled}
        {...name !== undefined ? { name: `${name}.unit` } : {}}
        options={units.map((candidate) => ({
          value: candidate.value,
          label: candidate.name ?? candidate.label,
        }))}
        value={shownUnit}
        onchange={(event) => {
          shownUnit = event.currentTarget.value;
          unit = shownUnit;
        }}
      />
    </FormFieldProvider>
  {/if}
</div>
