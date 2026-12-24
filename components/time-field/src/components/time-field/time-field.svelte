<script lang="ts" module>
  export type {
    TimeFieldChange,
    TimeFieldGranularity,
    TimeFieldProps,
  } from './time-field.types.ts';
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import type { Attachment } from 'svelte/attachments';

  import { default as Input } from '@lostgradient/input/components/input/index.ts';

  import { resolveFieldControl } from '@lostgradient/foundation/_internal/field-control.ts';
  import { getFormFieldContext } from '@lostgradient/foundation/_internal/form-field-context.ts';
  import FormFieldFrame from '@lostgradient/foundation/_internal/form-field-frame.svelte';
  import { isEdited, serverField } from '@lostgradient/foundation/_internal/server-field.ts';
  import { parseTimeString, serializeTimeParts } from '../../_internal/time-parts.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { TimeFieldProps } from './time-field.types.ts';
  import '@lostgradient/foundation/components/_field-chevron.css';
  import './time-field.css';

  let {
    id,
    value = $bindable<string | undefined>(undefined),
    granularity = 'minute',
    timezones,
    timezone = $bindable<string | undefined>(undefined),
    timezoneName,
    label,
    description,
    error,
    disabled = false,
    readonly = false,
    required = false,
    name,
    class: className,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    'aria-describedby': consumerDescribedBy,
    'aria-invalid': consumerAriaInvalid,
    onValueChange,
    ...rest
  }: TimeFieldProps = $props();

  const formField = getFormFieldContext();
  const includeSeconds = $derived(granularity === 'second');
  const inputStep = $derived(includeSeconds ? 1 : 60);
  let inputMirrorValue = $state<string | undefined>(undefined);
  let inputMirrorSourceValue = $state<string | undefined>(undefined);
  let inputElement: HTMLInputElement | undefined = $state();
  const inputValue = $derived(inputMirrorValue ?? value ?? '');
  const submittedValue = $derived(canonicalTimeValue(inputMirrorValue ?? value));
  let resetTimezoneBaseline = $state<string | undefined>(undefined);
  let skipTimezoneBaselineUpdate = false;

  untrack(() => {
    if (value === undefined) value = '';
    if (timezone === undefined && timezones && timezones.length > 0) timezone = timezones[0];
    resetTimezoneBaseline = timezone;
  });

  const resetTarget = untrack(() => canonicalTimeValue(value));
  const generatedId = $props.id();
  let hasMounted = $state(false);
  $effect(() => {
    hasMounted = true;
  });

  // A time or a time zone chosen in the server's HTML, before this hydrated, stays chosen.
  const served = serverField(generatedId);
  const servedZone = served?.querySelector('select');
  const servedTime = served?.querySelector<HTMLInputElement>('input[type="time"]');
  if (servedZone && isEdited(servedZone)) {
    timezone = servedZone.value;
    // Reset still returns to the zone the page was rendered with.
    skipTimezoneBaselineUpdate = true;
  }
  if (servedTime && isEdited(servedTime)) {
    value = untrack(() => canonicalTimeValue(servedTime.value));
  }

  $effect(() => {
    if (!timezones || timezones.length === 0) {
      return;
    }
    if (timezone === undefined || !timezones.includes(timezone)) {
      timezone = timezones[0];
    }
  });

  $effect(() => {
    if (skipTimezoneBaselineUpdate) {
      skipTimezoneBaselineUpdate = false;
      return;
    }
    resetTimezoneBaseline = timezone;
  });

  $effect(() => {
    if (inputMirrorValue === undefined) return;
    if (inputMirrorSourceValue === value) return;
    inputMirrorValue = undefined;
    inputMirrorSourceValue = undefined;
  });

  $effect(() => {
    if (value === undefined) return;
    const nextValue = canonicalTimeValue(value);
    if (value === nextValue) return;
    inputMirrorValue = undefined;
    inputMirrorSourceValue = undefined;
    value = nextValue;
  });

  const field = $derived(
    resolveFieldControl({
      id: formField?.controlId ?? id,
      generatedId,
      context: formField,
      localIdNamespace: 'time-field',
      hasDescription: !!description,
      hasError: !!error,
      consumerDescribedBy,
      consumerInvalid: consumerAriaInvalid,
      required: required ? true : undefined,
      disabled: disabled ? true : undefined,
    }),
  );
  const inputId = $derived(field.id);
  const labelId = $derived(label ? `${inputId}-label` : formField?.labelId);
  const timezoneLabelId = $derived(`${inputId}-timezone-label`);
  const descriptionId = $derived(field.ownDescriptionId);
  const errorId = $derived(field.ownErrorId);
  const describedBy = $derived(field.describedBy);
  const invalid = $derived(field.ariaInvalid);
  const resolvedDisabled = $derived(field.disabled);
  const resolvedRequired = $derived(field.required);
  const inputAriaLabel = $derived(
    label || formField?.labelId ? undefined : normalizeAriaText(ariaLabel),
  );
  const inputAriaLabelledBy = $derived(
    label ? undefined : (normalizeAriaText(ariaLabelledBy) ?? formField?.labelId),
  );
  const timezoneAriaLabelledBy = $derived(
    labelId
      ? `${labelId} ${timezoneLabelId}`
      : inputAriaLabelledBy
        ? `${inputAriaLabelledBy} ${timezoneLabelId}`
        : undefined,
  );
  const timezoneAriaLabel = $derived(
    timezoneAriaLabelledBy ? undefined : inputAriaLabel ? `${inputAriaLabel} timezone` : 'Timezone',
  );
  const resolvedTimezoneName = $derived(
    timezone !== undefined ? (timezoneName ?? (name ? `${name}-timezone` : undefined)) : undefined,
  );

  function emit(nextValue: string, nextTimezone = timezone): void {
    onValueChange?.({ value: nextValue, timezone: nextTimezone });
  }

  function normalizeAriaText(text: string | undefined | null): string | undefined {
    return typeof text === 'string' && text.trim().length > 0 ? text : undefined;
  }

  function resetTimezoneFor(options: readonly string[] | undefined): string | undefined {
    if (!options || options.length === 0) return resetTimezoneBaseline;
    return resetTimezoneBaseline && options.includes(resetTimezoneBaseline)
      ? resetTimezoneBaseline
      : options[0];
  }

  function canonicalTimeValue(nextValue: string | undefined): string {
    if (!nextValue) return '';
    const parsed = parseTimeString(nextValue);
    return parsed ? serializeTimeParts(parsed, includeSeconds) : '';
  }

  function handleInputChange(event: Event): void {
    if (resolvedDisabled || readonly) return;
    const target = event.currentTarget as HTMLInputElement;
    const nextValue = canonicalTimeValue(target.value);
    inputMirrorValue = undefined;
    inputMirrorSourceValue = undefined;
    value = nextValue;
    emit(nextValue);
  }

  function handleInput(event: Event): void {
    if (resolvedDisabled || readonly) return;
    inputMirrorSourceValue = value;
    inputMirrorValue = (event.currentTarget as HTMLInputElement).value;
  }

  const inputAttachment: Attachment<HTMLInputElement> = (element) => {
    inputElement = element;
    return () => {
      if (inputElement === element) inputElement = undefined;
    };
  };

  function handleTimezoneChange(event: Event): void {
    if (resolvedDisabled || readonly) return;
    const target = event.currentTarget as HTMLSelectElement;
    skipTimezoneBaselineUpdate = true;
    timezone = target.value;
    const nextValue = canonicalTimeValue(value);
    inputMirrorValue = undefined;
    inputMirrorSourceValue = undefined;
    value = nextValue;
    emit(nextValue, timezone);
  }

  $effect(() => {
    const form = inputElement?.form;
    if (!form) return;
    const resetValue = resetTarget;
    const resetTimezone = resetTimezoneFor(timezones);

    const handleReset = () => {
      if (resolvedDisabled) return;
      inputMirrorValue = undefined;
      inputMirrorSourceValue = undefined;
      value = resetValue;
      timezone = resetTimezone;
    };

    form.addEventListener('reset', handleReset);
    return () => form.removeEventListener('reset', handleReset);
  });
</script>

{#snippet controls()}
  <div class="cinder-time-field__controls" data-cinder-adopt={generatedId}>
    <!-- In the server's HTML the controls a person uses carry the names. After mount each name
         moves to the hidden input beside it, which holds the canonical value. -->
    <Input
      id={inputId}
      class="cinder-time-field__input"
      type="time"
      step={inputStep}
      name={hasMounted ? undefined : name}
      value={hasMounted ? inputValue : submittedValue}
      disabled={resolvedDisabled}
      {readonly}
      required={resolvedRequired}
      aria-label={inputAriaLabel}
      aria-labelledby={inputAriaLabelledBy}
      aria-describedby={describedBy}
      aria-invalid={invalid}
      oninput={handleInput}
      onchange={handleInputChange}
      {inputAttachment}
    />

    {#if name}
      <input
        type="hidden"
        name={hasMounted ? name : undefined}
        value={submittedValue}
        disabled={resolvedDisabled}
      />
    {/if}

    {#if timezones && timezones.length > 0}
      <span class="cinder-time-field__timezone-group">
        <span id={timezoneLabelId} class="cinder-time-field__timezone-label">Timezone</span>
        <span class="cinder-time-field__timezone-control">
          <select
            class="cinder-time-field__timezone"
            title={timezone}
            aria-label={timezoneAriaLabel}
            aria-labelledby={timezoneAriaLabelledBy}
            aria-describedby={describedBy}
            name={hasMounted || readonly ? undefined : resolvedTimezoneName}
            value={timezone}
            disabled={resolvedDisabled || readonly}
            onchange={handleTimezoneChange}
          >
            {#each timezones as option (option)}
              <option value={option}>{option}</option>
            {/each}
          </select>
          <span class="cinder-_field-chevron" aria-hidden="true"></span>
        </span>
      </span>
    {/if}

    {#if resolvedTimezoneName}
      <!-- A select has no read-only state, so a read-only zone is submitted from here. So is a
           zone with no choices to show. -->
      <input
        type="hidden"
        name={hasMounted || readonly || !timezones?.length ? resolvedTimezoneName : undefined}
        value={timezone}
        disabled={resolvedDisabled}
      />
    {/if}
  </div>
{/snippet}

<FormFieldFrame
  {...rest}
  id={inputId}
  {label}
  {description}
  {error}
  required={resolvedRequired}
  disabled={resolvedDisabled}
  class={classNames('cinder-time-field', className)}
  labelClass="cinder-time-field__label"
  descriptionClass="cinder-time-field__description"
  errorClass="cinder-time-field__error"
  {descriptionId}
  {errorId}
  control={controls}
/>
