<script lang="ts" module>
  export type {
    PhoneInputChange,
    PhoneInputCountryCode,
    PhoneInputCountryOption,
    PhoneInputProps,
  } from './phone-input.types.ts';
</script>

<script lang="ts">
  import RequiredMarker from '@lostgradient/foundation/_internal/required-marker.svelte';
  import type {
    PhoneInputCountryCode,
    PhoneInputCountryOption,
    PhoneInputProps,
  } from './phone-input.types.ts';
  import { default as Input } from '@lostgradient/input/components/input/index.ts';
  import { default as Select } from '@lostgradient/select/components/select/index.ts';
  import { CircleAlert } from '@lostgradient/foundation/components/icons/index.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';

  import {
    ariaInvalid,
    composeDescribedBy,
    describeId,
    errorId as buildErrorId,
  } from '@lostgradient/foundation/_internal/field-control.ts';
  import { getFormFieldContext } from '@lostgradient/foundation/_internal/form-field-context.ts';
  import { getLocaleContext } from '@lostgradient/foundation/_internal/locale-context.ts';
  import {
    UNHYDRATED_ATTRIBUTE,
    unhydratedElement,
  } from '@lostgradient/foundation/_internal/unhydrated-element.ts';
  import { untrack } from 'svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import {
    computeNationalResult,
    digitsOnly,
    displayNameForCountry,
    formatNationalAsYouType,
    getCountryCallingCode,
    parseE164Value,
    resolveCountryList,
  } from './phone-input-formatting.ts';
  import { createPhoneInputState } from './phone-input-state.svelte.ts';
  import '@lostgradient/foundation/components/_form-field-error.css';
  import './phone-input.css';

  let {
    id,
    value = $bindable(''),
    country = $bindable<PhoneInputCountryCode>('US'),
    countries,
    locale,
    label,
    labelVisible = true,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    description,
    error,
    disabled,
    required,
    name,
    class: className,
    onValueChange,
  }: PhoneInputProps = $props();

  const initialCountry = untrack(() => country);
  const initialValue = untrack(() => value);

  const context = getFormFieldContext();
  const localeContext = getLocaleContext();

  const { countries: allowedCountries, usedFallback } = $derived.by(() =>
    resolveCountryList(countries),
  );

  $effect(() => {
    if (usedFallback) {
      devWarn(
        `[cinder/PhoneInput] No supported country in the provided countries allow-list — falling back to ['US'].`,
      );
    }
  });

  const resolvedLocale = $derived.by(() => {
    if (locale) return locale;
    if (localeContext?.locale) return localeContext.locale;
    if (typeof navigator !== 'undefined' && typeof navigator.language === 'string') {
      return navigator.language;
    }
    return 'en-US';
  });

  const countryOptions = $derived<PhoneInputCountryOption[]>(
    allowedCountries.map((code) => {
      const displayName = displayNameForCountry(code, resolvedLocale);
      const callingCode = getCountryCallingCode(code);
      return {
        code,
        callingCode,
        displayName,
        label: `${displayName} +${callingCode}`,
      };
    }),
  );
  const selectOptions = $derived(
    countryOptions.map((option) => ({ value: option.code, label: option.label })),
  );

  function isAllowed(code: PhoneInputCountryCode): boolean {
    return allowedCountries.includes(code);
  }

  /** Type-guard sourced from the live allow-list so we never widen an unknown string. */
  function isCountryCode(rawCode: string): rawCode is PhoneInputCountryCode {
    return (allowedCountries as readonly string[]).includes(rawCode);
  }

  function fallbackCountry(): PhoneInputCountryCode {
    return allowedCountries[0] ?? 'US';
  }

  function synchronizeNationalDigitsToCountry(
    nextCountry: PhoneInputCountryCode,
    options: { recomputeValue?: boolean } | undefined = undefined,
  ): void {
    const { recomputeValue = true } = options ?? {};
    const nationalDigits = digitsOnly(nationalDisplay);
    nationalDisplay = formatNationalAsYouType(nextCountry, nationalDigits);
    if (!recomputeValue) return;
    const result = computeNationalResult(nextCountry, nationalDigits);
    if (result.value !== value) {
      value = result.value;
    }
    knownValue = result.value;
  }

  // Internal visible national-number string. Kept separate so an internally
  // emitted `''` (incomplete / invalid) does not wipe the user's in-progress
  // digits from the field.
  let nationalDisplay = $state('');
  // The composed Select owns its native reset binding independently of the
  // externally controlled country. Reconcile it after form reset finishes.
  let selectedCountry = $derived(isAllowed(country) ? country : fallbackCountry());

  // Snapshots of the value/country/allow-list the component is "in sync with"
  // so we can detect external rewrites without re-acting to our own
  // emissions. Plain `let` — not reactive.
  let knownValue: string | null = null;
  let knownCountry: PhoneInputCountryCode | null = null;
  let knownAllowList: readonly PhoneInputCountryCode[] = [];
  let fieldRoot = $state<HTMLElement>();

  const phoneInputState = createPhoneInputState({
    getCountry: () => country,
    setCountry: (next) => {
      country = next;
    },
    getDisplay: () => nationalDisplay,
    setDisplay: (next) => {
      nationalDisplay = next;
    },
    getValue: () => value,
    setValue: (next) => {
      value = next;
    },
    setKnownValue: (next) => {
      knownValue = next;
    },
    setKnownCountry: (next) => {
      knownCountry = next;
    },
    isAllowed,
    isCountryCode,
    fallbackCountry,
    getInitialValue: () => initialValue,
    getInitialCountry: () => initialCountry,
    getFieldRoot: () => fieldRoot,
    setSelectedCountry: (next) => {
      selectedCountry = next;
    },
    getOnValueChange: () => onValueChange,
  });
  const {
    chooseCountry,
    enterNational,
    handleCountryChange,
    handleFormReset,
    handleNationalInput,
  } = phoneInputState;

  // False in server HTML and until mount: the two visible controls always submit
  // `name.country` and `name.national`, and `name` (E.164) is added at mount.
  let mounted = $state(false);
  // Read before the template writes over what a person entered into server HTML.
  const enteredBeforeHydration = untrack(() => {
    const select = unhydratedElement(`${id}-country`, 'select');
    const input = unhydratedElement(id, 'input');
    return select && input ? { country: select.value, national: input.value } : undefined;
  });

  /**
   * Synchronise to external `value` changes. It also runs while initializing, so server HTML
   * shows a prefilled number under its own country.
   */
  function showExternalValue(): void {
    if (value === knownValue) return;
    knownValue = value;
    if (!value) {
      nationalDisplay = '';
      return;
    }
    const parsed = parseE164Value(value);
    if (!parsed) {
      nationalDisplay = value;
      return;
    }
    if (!isAllowed(parsed.country)) {
      // External value lands on a disallowed country: switch the dropdown to
      // the fallback so the field keeps a sensible context, but hold the
      // visible text as the literal E.164 input so the user can correct it.
      country = fallbackCountry();
      knownCountry = country;
      nationalDisplay = value;
      return;
    }
    country = parsed.country;
    knownCountry = parsed.country;
    nationalDisplay = parsed.formatted;
  }
  untrack(showExternalValue);
  $effect(showExternalValue);

  /**
   * Synchronise to external `country` changes. Reformat the existing digits
   * for the new country and recompute the canonical E.164 value from those
   * same digits, but never emit. Initial `country` prop comes through this
   * path too.
   */
  $effect(() => {
    if (country === knownCountry) return;
    knownCountry = country;
    if (!isAllowed(country)) {
      devWarn(
        `[cinder/PhoneInput] country="${country}" is not in the countries allow-list — falling back to "${fallbackCountry()}".`,
      );
      country = fallbackCountry();
      return;
    }
    if (nationalDisplay) {
      const shouldRecomputeValue = value === '' || parseE164Value(value) !== null;
      synchronizeNationalDigitsToCountry(country, {
        recomputeValue: shouldRecomputeValue,
      });
    }
  });

  /**
   * React when the allow-list itself changes — re-validate the selected
   * country, reformat the visible digits, AND recompute the bindable E.164
   * `value`. Without the value recompute, the public API can diverge from
   * the visible state (e.g. shrinking countries from ['US','GB'] to ['US']
   * while `value` is `+442079460958` would keep the disallowed E.164 string
   * on the prop, and expanding ['US'] to ['US','GB'] while value points at
   * a GB number would leave the dropdown on the fallback US). Prop
   * synchronization — never fires `onValueChange`.
   */
  $effect(() => {
    if (allowedCountries === knownAllowList) return;
    knownAllowList = allowedCountries;

    // Allow-list expanded such that the value's parsed country is now allowed:
    // recover the original country/display by reparsing `value`.
    if (value) {
      const parsed = parseE164Value(value);
      if (parsed && isAllowed(parsed.country) && parsed.country !== country) {
        country = parsed.country;
        knownCountry = parsed.country;
        nationalDisplay = parsed.formatted;
        return;
      }
    }

    if (!isAllowed(country)) {
      country = fallbackCountry();
      knownCountry = country;
      // Bring the bindable `value` back in line with the new selection.
      // `''` when the preserved digits are not a valid number under the
      // fallback country — consumers see a clean state, not stale E.164.
      const shouldRecomputeValue = value === '' || parseE164Value(value) !== null;
      synchronizeNationalDigitsToCountry(country, {
        recomputeValue: shouldRecomputeValue,
      });
    }
  });

  // Declared after the synchronising effects, so what was entered lands last.
  $effect(() => {
    mounted = true;
    const entered = enteredBeforeHydration;
    if (!entered) return;
    untrack(() => {
      const shown = nationalDisplay;
      if (entered.country !== selectedCountry) chooseCountry(entered.country);
      if (entered.national !== shown) enterNational(entered.national);
    });
  });

  $effect(() => {
    const form = fieldRoot?.closest('form');
    if (!form) return;
    form.addEventListener('reset', handleFormReset);
    return () => form.removeEventListener('reset', handleFormReset);
  });

  const groupLabelId = $derived(label ? `${id}-label` : undefined);
  const countrySelectId = $derived(`${id}-country`);
  const countryLabelId = $derived(`${id}-country-label`);
  const nationalInputId = $derived(id);
  const nationalLabelId = $derived(`${id}-national-label`);
  const selectedCountryOption = $derived(
    countryOptions.find((option) => option.code === country) ?? countryOptions[0],
  );
  const countryAccessibleLabel = $derived(
    selectedCountryOption
      ? `Country: ${selectedCountryOption.displayName}, +${selectedCountryOption.callingCode}`
      : 'Country',
  );
  const countrySummary = $derived(
    selectedCountryOption
      ? `${selectedCountryOption.code} +${selectedCountryOption.callingCode}`
      : country,
  );

  const defaultDescriptionId = $derived(describeId(id, !!description));
  const defaultErrorId = $derived(buildErrorId(id, !!error));
  const ownDescriptionId = $derived(
    description && defaultDescriptionId === context?.descriptionId
      ? `${id}-phone-description`
      : defaultDescriptionId,
  );
  const ownErrorId = $derived(
    error && defaultErrorId === context?.errorId ? `${id}-phone-error` : defaultErrorId,
  );
  const describedBy = $derived(
    composeDescribedBy(ownDescriptionId, ownErrorId, context?.describedBy),
  );
  const resolvedAriaInvalid = $derived(error ? ariaInvalid(true) : context?.invalid);
  const resolvedRequired = $derived(required ?? context?.required ?? false);
  const resolvedDisabled = $derived(disabled ?? context?.disabled ?? false);
  const resolvedAriaLabel = $derived(
    typeof ariaLabel === 'string' && ariaLabel.trim().length > 0 ? ariaLabel : undefined,
  );
  const resolvedAriaLabelledBy = $derived(
    typeof ariaLabelledBy === 'string' && ariaLabelledBy.trim().length > 0
      ? ariaLabelledBy
      : undefined,
  );

  const resolvedGroupLabelledBy = $derived.by(() => {
    if (groupLabelId) return groupLabelId;
    if (context?.labelId) return context.labelId;
    if (resolvedAriaLabelledBy) return resolvedAriaLabelledBy;
    return undefined;
  });

  const groupAriaLabel = $derived(
    !resolvedGroupLabelledBy && !resolvedAriaLabelledBy ? resolvedAriaLabel : undefined,
  );

  function controlLabelledBy(controlLabelId: string): string | undefined {
    if (resolvedGroupLabelledBy) return `${resolvedGroupLabelledBy} ${controlLabelId}`;
    if (groupAriaLabel) return undefined;
    return controlLabelId;
  }

  function controlAriaLabel(controlLabel: string): string | undefined {
    return groupAriaLabel ? `${groupAriaLabel} ${controlLabel}` : undefined;
  }

  const hasGroupAccessibleName = $derived(
    !!label || !!context?.labelId || !!resolvedAriaLabelledBy || !!resolvedAriaLabel,
  );

  $effect(() => {
    if (!hasGroupAccessibleName) {
      devWarn(
        `[cinder/PhoneInput] No accessible name source for id="${id}". Provide a label, aria-label, aria-labelledby, or wrap in a FormField.`,
      );
    }
  });

  // The submittable value: only forward the E.164 value when we know it is
  // valid for the currently allowed country. Otherwise the hidden input
  // carries an empty string so the form doesn't accept malformed numbers
  // silently.
  const submittedValue = $derived.by(() => {
    if (!value) return '';
    const parsed = parseE164Value(value);
    if (!parsed) return '';
    if (!isAllowed(parsed.country)) return '';
    // Guard against a stale E.164 from a previous country (e.g. consumer
    // changed `country` externally without updating `value`). The country
    // effect reformats the visible field but cannot always recompute `value`
    // — if the parsed country no longer matches the selected one, do not
    // submit the prior number.
    if (parsed.country !== country) return '';
    // Use libphonenumber's canonical E.164 string — `parseE164Value` already
    // rejects non-strict input, but `parsed.e164` guarantees the submitted
    // value is exactly the normalized form.
    return parsed.isValid ? parsed.e164 : '';
  });
</script>

<div
  bind:this={fieldRoot}
  class={classNames('cinder-phone-input-field', className)}
  data-cinder-disabled={resolvedDisabled || undefined}
>
  {#if label}
    <span
      id={groupLabelId}
      class={classNames('cinder-phone-input-field__label', !labelVisible && 'cinder-sr-only')}
      data-disabled={resolvedDisabled || undefined}
    >
      {label}
      {#if resolvedRequired}
        <RequiredMarker />
      {/if}
    </span>
  {/if}

  <!--
    aria-invalid / aria-required on the role="group" wrapper are a deliberate
    supplemental signal and are ALSO set on the inner <select> and <input>
    (where they are formally supported and tested). The visible error is
    referenced via aria-describedby. ARIA does not list these states for
    role=group, so the lint rule is a false positive for this tested tradeoff.
  -->
  <!-- svelte-ignore a11y_role_supports_aria_props -->
  <div
    class="cinder-phone-input"
    role="group"
    aria-labelledby={resolvedGroupLabelledBy}
    aria-label={groupAriaLabel}
    aria-describedby={describedBy}
    aria-invalid={resolvedAriaInvalid}
    aria-required={resolvedRequired || undefined}
    aria-disabled={resolvedDisabled || undefined}
  >
    <div class="cinder-phone-input__country" data-disabled={resolvedDisabled || undefined}>
      <span id={countryLabelId} class="cinder-sr-only">{countryAccessibleLabel}</span>
      <Select
        id={countrySelectId}
        name={name ? `${name}.country` : undefined}
        {...{ [UNHYDRATED_ATTRIBUTE]: mounted ? undefined : '' }}
        options={selectOptions}
        bind:value={selectedCountry}
        aria-label={controlAriaLabel(countryAccessibleLabel)}
        aria-labelledby={controlLabelledBy(countryLabelId)}
        aria-describedby={describedBy}
        aria-invalid={resolvedAriaInvalid}
        disabled={resolvedDisabled}
        required={resolvedRequired}
        onchange={handleCountryChange}
      />
      <span class="cinder-phone-input__country-summary" aria-hidden="true">
        {countrySummary}
      </span>
    </div>

    <span id={nationalLabelId} class="cinder-sr-only">Phone number</span>
    <Input
      id={nationalInputId}
      name={name ? `${name}.national` : undefined}
      {...{ [UNHYDRATED_ATTRIBUTE]: mounted ? undefined : '' }}
      class="cinder-phone-input__national"
      type="tel"
      inputmode="tel"
      autocomplete="tel-national"
      value={nationalDisplay}
      aria-label={controlAriaLabel('Phone number')}
      aria-labelledby={controlLabelledBy(nationalLabelId)}
      aria-describedby={describedBy}
      aria-invalid={resolvedAriaInvalid}
      aria-required={resolvedRequired || undefined}
      disabled={resolvedDisabled}
      required={resolvedRequired}
      oninput={handleNationalInput}
    />
  </div>

  {#if name && mounted}
    <input
      type="hidden"
      {name}
      value={submittedValue}
      required={resolvedRequired}
      disabled={resolvedDisabled}
    />
  {/if}

  {#if description}
    <p id={ownDescriptionId} class="cinder-phone-input-field__description">{description}</p>
  {/if}

  {#if error}
    <p
      id={ownErrorId}
      class="cinder-form-field__error cinder-phone-input-field__error"
      data-cinder-error=""
      aria-live="polite"
      aria-atomic="true"
    >
      <CircleAlert size={14} aria-hidden="true" class="cinder-form-field__glyph" />
      <span class="cinder-form-field__error-body">{error}</span>
    </p>
  {/if}
</div>
