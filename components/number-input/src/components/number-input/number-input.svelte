<script lang="ts" module>
  export type { NumberInputProps } from './number-input.types.ts';
</script>

<script lang="ts">
  import { default as Input } from '@lostgradient/input/components/input/index.ts';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ChevronUp from '@lucide/svelte/icons/chevron-up';
  import type { NumberInputProps } from './number-input.types.ts';
  import { onMount, untrack } from 'svelte';

  import { getFormFieldContext } from '@lostgradient/foundation/_internal/form-field-context.ts';
  import {
    getLocaleContext,
    resolveLocale,
  } from '@lostgradient/foundation/_internal/locale-context.ts';
  import {
    isEdited,
    reportsEarlyAnswers,
    serverField,
    TAKE_TEXT_EVENT,
  } from '@lostgradient/foundation/_internal/server-field.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { formatNumber } from '@lostgradient/foundation/utilities/format-number.ts';
  import {
    parseLocaleNumber,
    type ParseLocaleNumberResult,
  } from '@lostgradient/foundation/utilities/parse-locale-number.ts';
  import {
    createStepController,
    attachInputNode,
    applyCommit,
    fractionalDigits,
    isValidStep,
    normalizeCommitValue,
    roundToPrecision,
    synchronizeValidity,
    toAriaInvalidValue,
    installFormListeners,
    type CommitSource,
    type ParseStatus,
  } from './number-input-logic.svelte.ts';
  import './number-input.css';

  let {
    id,
    value = $bindable(null),
    min,
    max,
    step,
    format,
    locale,
    disabled,
    required,
    name,
    label,
    description,
    error,
    inputAttachment,
    class: className,
    adornment,
    units,
    unit = $bindable(),
    unitLabel,
    onUnitChange,
    size,
    quietBorder,
    commitWhileTyping = false,
    onValueChange,
    onblur: consumerBlur,
    'aria-describedby': consumerDescribedBy,
    ...rest
  }: NumberInputProps = $props();

  const fieldKey = $props.id();
  const context = getFormFieldContext();
  const localeContext = getLocaleContext();

  let editorBuffer = $state('');
  let isFocused = $state(false);
  let hasMounted = $state(false);
  let inputElement: HTMLInputElement | undefined = $state();

  $effect(() => {
    hasMounted = true;
    untrack(() => {
      if (malformedError) inputElement?.setCustomValidity('Please enter a valid number.');
    });
  });
  // Two-part internal-invalid surface: malformed (parse failure) and
  // required-empty (no value when the field demands one). Both drive
  // `aria-invalid` so screen readers stay aligned with native validity.
  let malformedError = $state(false);
  let requiredEmptyError = $state(false);

  const resetTarget = untrack(() => value);

  const resolvedLocale = $derived(
    resolveLocale(locale, localeContext?.locale, hasMounted ? navigator.language : undefined),
  );

  const resolvedMin = $derived(typeof min === 'number' && Number.isFinite(min) ? min : -Infinity);
  const resolvedMax = $derived(typeof max === 'number' && Number.isFinite(max) ? max : Infinity);

  const incrementStep = $derived(isValidStep(step) ? step : 1);
  const snapStep = $derived(isValidStep(step) ? step : null);

  const resolvedRequired = $derived(required ?? context?.required ?? false);
  const resolvedDisabled = $derived(disabled ?? context?.disabled ?? false);

  // Text typed into the server's HTML before this hydrated stays, and becomes the value. A named
  // field showed the plain number there, so it is read as one, whatever the locale or format. Nobody
  // committed anything, so `onValueChange` is not called, unless a form around the field keeps its
  // own model and asked for it. A field that still has focus is still being typed in: its text stays
  // character for character, and `draftLocale` says to go on reading it as the server's HTML showed
  // it until the field is left.
  const reports = reportsEarlyAnswers();
  let taken: 'number' | 'unreadable' | undefined;
  let draftLocale: string | null = $state(null);
  const served = serverField(fieldKey)?.querySelector<HTMLInputElement>(
    'input.cinder-number-input__input',
  );
  if (served) {
    const text = served.value;
    const focused = document.activeElement === served;
    const servedLocale = untrack(() => resolvedLocale);
    if (focused) {
      isFocused = true;
      editorBuffer = text;
      draftLocale = servedLocale;
    }
    if (isEdited(served)) {
      const number =
        text.trim() === '' ? null : untrack(() => readServedNumber(text.trim(), servedLocale));
      value = number ?? null;
      taken = number === undefined ? 'unreadable' : 'number';
      if (!focused && number === undefined) {
        editorBuffer = text;
        malformedError = true;
      }
    }
  }

  onMount(() => {
    if (!reports || taken === undefined) return;
    if (taken === 'number') {
      onValueChange?.(value ?? null);
      return;
    }
    // There is no number to report. The text is announced, so the form holds it and refuses it.
    // A field still being typed in is not judged until it is left.
    const typing = document.activeElement === inputElement;
    inputElement?.dispatchEvent(new Event('input', { bubbles: true }));
    malformedError = !typing;
  });

  $effect(() => {
    const input = inputElement;
    if (!input) return;
    const take = (): void => {
      editorBuffer = input.value;
      commitLeftText(editorBuffer);
    };
    input.addEventListener(TAKE_TEXT_EVENT, take);
    return () => input.removeEventListener(TAKE_TEXT_EVENT, take);
  });

  /** `undefined` when the text is not a number. */
  function readServedNumber(text: string, shownIn: string): number | undefined {
    if (name) {
      const plain = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text);
      return plain && Number.isFinite(Number(text)) ? Number(text) : undefined;
    }
    const result = parseLocaleNumber(text, shownIn, format);
    if (result.status !== 'valid') return undefined;
    return format?.style === 'percent' ? roundToPrecision(result.value / 100, 12) : result.value;
  }

  /** The number the field's text stands for, in the units `value` holds. */
  function readText(text: string): ParseLocaleNumberResult {
    if (draftLocale !== null) {
      if (text.trim() === '') return { value: null, status: 'empty' };
      const number = readServedNumber(text.trim(), draftLocale);
      return number === undefined
        ? { value: null, status: 'malformed' }
        : { value: number, status: 'valid' };
    }
    const result = parseLocaleNumber(text, resolvedLocale, format);
    if (result.status !== 'valid' || format?.style !== 'percent') return result;
    const precision = Math.max(2, fractionalDigits(result.value) + 2);
    return { value: roundToPrecision(result.value / 100, precision), status: 'valid' };
  }

  /** Ends a draft taken over at hydration: the text is this field's own from here on. */
  function endDraft(): void {
    if (draftLocale === null) return;
    draftLocale = null;
    if (isFocused && value !== null && value !== undefined) editorBuffer = buildEditDisplay(value);
  }

  // Three commit sources — that's the smallest set that captures the actually-
  // distinct behaviors:
  // - 'delta': user pressed a stepper or arrow/page/home/end — value is already
  //   step-aligned, so snap-to-grid is skipped. onValueChange fires.
  // - 'typed': user committed via blur/enter/submit — apply snap-to-grid.
  //   onValueChange fires unless the source is a serialization-only event.
  // - 'reset': form reset — like typed in that snap doesn't apply (we're
  //   restoring value verbatim), but always fires onValueChange.
  /**
   * Apply the value to component state and side-effects: native validity,
   * onValueChange callback, and the bindable `value` write. Returns the value that
   * was actually applied so callers can chain.
   */
  const commit = (
    next: number | null,
    parseStatus: ParseStatus,
    emitChange: boolean,
  ): number | null =>
    applyCommit(next, parseStatus, emitChange, {
      disabled: resolvedDisabled,
      required: resolvedRequired,
      current: value,
      input: inputElement,
      setMalformed: (nextValue) => {
        malformedError = nextValue;
      },
      setRequiredEmpty: (nextValue) => {
        requiredEmptyError = nextValue;
      },
      markInternal: () => {
        isInternalValueChange = true;
      },
      setValue: (nextValue) => {
        value = nextValue;
      },
      emit: (nextValue) => onValueChange?.(nextValue),
    });

  /**
   * Commit a numeric value. For `'typed'` sources the value is snapped to the
   * step grid (if `step` is set), then clamped. For `'delta'` and `'reset'`
   * sources the value is only clamped.
   */
  function commitFromNumber(
    source: CommitSource,
    raw: number | null,
    parseStatus: ParseStatus = 'valid',
  ): number | null {
    const result = normalizeCommitValue({
      source,
      raw,
      parseStatus,
      min: resolvedMin,
      max: resolvedMax,
      snapStep,
    });
    return commit(result.value, result.parseStatus, true);
  }

  /**
   * Commit by parsing user-typed text via the locale parser, then routing the
   * canonical numeric value through `commitFromNumber`.
   */
  function commitFromText(source: CommitSource, text: string): number | null {
    const result = readText(text);
    if (result.status !== 'valid') {
      return commit(null, result.status, true);
    }
    return commitFromNumber(source, result.value, 'valid');
  }

  // Track value changes initiated from within the component so the "parent
  // always wins during focus" effect below doesn't fight a commit. Reactive
  // because two distinct $effects read it across the same flush.
  let isInternalValueChange = $state(false);

  // Set to true by the Enter key handler immediately before requestSubmit() so
  // the capture-phase submit listener knows the value was already flushed and
  // can skip the redundant commitFromText call (preventing double onValueChange).
  let enterKeyFlushed = false;

  // formattedValue and displayValue collapsed into one derived expression.
  // When the last commit was malformed we keep the user's typed text visible
  // so they can correct it instead of having their input erased.
  const displayValue = $derived(
    isFocused
      ? editorBuffer
      : malformedError
        ? editorBuffer
        : value === null || value === undefined
          ? ''
          : // A named field's server HTML submits this text itself, so it holds the plain number.
            name && !hasMounted
            ? String(value)
            : formatNumber(value, resolvedLocale, format),
  );

  // Parent always wins: when `value` changes from outside while focused,
  // replace the in-progress editor buffer with a fresh edit-display. We use
  // `$derived` to capture only the value/locale/format inputs (not
  // `isFocused`) so re-focusing after a malformed blur doesn't accidentally
  // clobber the user's typed text. The effect that consumes this derived
  // only writes to `editorBuffer` when the underlying value actually changes.
  const parentValueSignature = $derived(
    `${value ?? ''}|${resolvedLocale}|${JSON.stringify(format ?? null)}`,
  );
  let lastSeenParentSignature = untrack(() => parentValueSignature);
  $effect(() => {
    const signature = parentValueSignature;
    if (signature === lastSeenParentSignature) return;
    const valueChanged = signature.split('|')[0] !== lastSeenParentSignature.split('|')[0];
    // With no value before or after, only the locale or format changed: nothing to redraw, and text
    // still being typed stays.
    const stillEmpty = lastSeenParentSignature.startsWith('|') && signature.startsWith('|');
    lastSeenParentSignature = signature;
    if (stillEmpty) return;
    if (isInternalValueChange) {
      isInternalValueChange = false;
      return;
    }
    // A locale learned on mount leaves a draft alone; a new value replaces it.
    if (!isFocused || (draftLocale !== null && !valueChanged)) return;
    draftLocale = null;
    editorBuffer = value === null || value === undefined ? '' : buildEditDisplay(value);
  });

  // Validity-sync for required/disabled changes outside the commit path. Also
  // clears the malformed flag whenever value flips to a defined number from
  // outside the component — the parent assigning a valid number means the
  // input is no longer in a parse-failure state. Keeps required-empty validity
  // in lockstep with the `requiredEmptyError` flag so aria-invalid and native
  // validity never diverge.
  $effect(() => {
    if (!inputElement) return;
    synchronizeValidity(inputElement, {
      disabled: resolvedDisabled,
      value,
      internalChange: isInternalValueChange,
      focused: isFocused,
      required: resolvedRequired,
      malformed: malformedError,
      requiredEmpty: requiredEmptyError,
      clearErrors: () => {
        malformedError = false;
        requiredEmptyError = false;
      },
      setRequiredEmpty: (nextValue) => {
        requiredEmptyError = nextValue;
      },
    });
  });

  function buildEditDisplay(v: number): string {
    const editFormat: Intl.NumberFormatOptions = {
      ...format,
      style: 'decimal',
      useGrouping: false,
      currency: undefined,
      currencyDisplay: undefined,
      notation: 'standard',
      compactDisplay: undefined,
    };
    if (format?.style === 'percent') {
      const asPercent = roundToPrecision(v * 100, 12);
      return formatNumber(asPercent, resolvedLocale, editFormat);
    }
    return formatNumber(v, resolvedLocale, editFormat);
  }

  function ariaValueNowFromText(text: string): number | undefined {
    const result = readText(text);
    if (result.status !== 'valid' || result.value === null) return undefined;
    // `value` holds a percent as a fraction; the field shows it as a percentage.
    const shown =
      format?.style === 'percent' ? roundToPrecision(result.value * 100, 12) : result.value;
    return Number.isFinite(shown) ? shown : undefined;
  }

  const resolvedAriaValueNow = $derived(
    isFocused
      ? ariaValueNowFromText(editorBuffer)
      : value === null || value === undefined
        ? undefined
        : format?.style === 'percent'
          ? roundToPrecision(value * 100, 12)
          : value,
  );
  const resolvedAriaValueMin = $derived(
    Number.isFinite(resolvedMin)
      ? format?.style === 'percent'
        ? roundToPrecision(resolvedMin * 100, 12)
        : resolvedMin
      : undefined,
  );
  const resolvedAriaValueMax = $derived(
    Number.isFinite(resolvedMax)
      ? format?.style === 'percent'
        ? roundToPrecision(resolvedMax * 100, 12)
        : resolvedMax
      : undefined,
  );

  function onFocus(event: FocusEvent & { currentTarget: EventTarget & HTMLInputElement }) {
    // Preserve the editor buffer when re-focusing after a malformed blur so
    // the user can correct their own text instead of having it disappear.
    if (!malformedError) {
      editorBuffer = value === null || value === undefined ? '' : buildEditDisplay(value);
    }
    isFocused = true;
    // The text shown for editing (`4096` for `4,096`) replaces the shown text now, and the whole of
    // it is selected. A browser puts the caret at the end of text a script writes, and it cannot be
    // asked here what was selected: for `select()` and for a pointer press it applies the selection
    // after this event. A press still places its caret afterwards; a Tab or a script's `select()`
    // (a test's `fill`) leaves the whole text selected, so the next key replaces or deletes it.
    const input = event.currentTarget;
    if (input.value === editorBuffer) return;
    input.value = editorBuffer;
    input.setSelectionRange(0, editorBuffer.length);
  }

  /**
   * Commits the text of a field that is being left (blur, Enter, or a form submit). With
   * `commitWhileTyping` a number was already reported as it was typed, and a number nobody typed is
   * only the value shown back, rounded for display (90 minutes read in hours is `1.5`, 1 minute is
   * `0.017`), so committing it would change the value. Only text still to judge (empty, or not a
   * number) is committed.
   */
  function commitLeftText(text: string): void {
    if (!(commitWhileTyping && readText(text).status === 'valid')) commitFromText('typed', text);
    endDraft();
  }

  function onBlur(event: FocusEvent & { currentTarget: EventTarget & HTMLInputElement }) {
    const buffered = editorBuffer;
    isFocused = false;
    commitLeftText(buffered);
    consumerBlur?.(event);
  }

  function onInput(event: Event & { currentTarget: EventTarget & HTMLInputElement }) {
    editorBuffer = event.currentTarget.value;
    // Clear any prior malformed state as soon as the user starts re-typing —
    // and clear the matching native customValidity message so aria-invalid
    // and `input.validity.customError` move together.
    if (malformedError) {
      malformedError = false;
      inputElement?.setCustomValidity('');
    }
    // Text that is not a number yet is left for the blur to judge, so typing `-` or a lone
    // separator never flags the field or reports a value. Anything else commits as a blur would.
    if (commitWhileTyping && readText(editorBuffer).status !== 'malformed') {
      commitFromText('typed', editorBuffer);
    }
  }

  const stepController = createStepController({
    getValue: () => value,
    readEditor: () => readText(editorBuffer),
    setEditorBuffer: (next) => {
      draftLocale = null;
      editorBuffer = next;
    },
    getFocused: () => isFocused,
    getFormat: () => format,
    getMin: () => resolvedMin,
    getMax: () => resolvedMax,
    getStep: () => incrementStep,
    commitNumber: (source, raw) => commitFromNumber(source, raw),
    buildEditDisplay,
    focus: () => inputElement?.focus(),
  });

  // A press on the unit, or on the slack after it, focuses the field. Preventing the default keeps
  // the press from moving focus to the body first, which would blur a field already in use.
  function focusFromAdornment(event: PointerEvent) {
    if (resolvedDisabled || event.button !== 0) return;
    event.preventDefault();
    inputElement?.focus();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (resolvedDisabled) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      commitLeftText(isFocused ? editorBuffer : '');
      const form = inputElement?.closest('form');
      if (!form) return;
      if (form.checkValidity()) {
        enterKeyFlushed = true;
        form.requestSubmit();
      } else {
        form.reportValidity();
      }
      return;
    }
    stepController.onKeyDown(event);
  }

  $effect(() => {
    if (!inputElement) return;
    return installFormListeners(inputElement, {
      isDisabled: () => resolvedDisabled,
      isFocused: () => isFocused,
      hasEnterKeyFlush: () => enterKeyFlushed,
      clearEnterKeyFlush: () => {
        enterKeyFlushed = false;
      },
      flushSubmit: () => commitLeftText(editorBuffer),
      reset: () => {
        commitFromNumber('reset', resetTarget, resetTarget === null ? 'empty' : 'valid');
        endDraft();
      },
    });
  });

  // Internal error region — rendered when the parse failed and the consumer
  // didn't supply their own `error` text. Without it, screen readers would
  // hear `aria-invalid="true"` with no associated message describing why.
  const internalErrorMessage = $derived(
    !error && malformedError
      ? 'Please enter a valid number.'
      : !error && requiredEmptyError
        ? 'Please enter a number.'
        : null,
  );
  const internalErrorId = $derived(internalErrorMessage ? `${id}-internal-error` : undefined);

  // `hasError` is scoped to the consumer's `error` text (which drives the
  // rendered error <p> and its id). The broader invalid surface — internal
  // parse failure or required-empty — is fed through `consumerInvalid` so it
  // sets aria-invalid without fabricating an error-element id that points at
  // nothing. The internal message is wired into describedBy via its own id.
  const internalInvalid = $derived(malformedError || requiredEmptyError ? 'true' : undefined);

  const resolvedAriaInvalid = $derived(internalInvalid ?? toAriaInvalidValue(rest['aria-invalid']));

  const incrementDisabled = $derived(
    resolvedDisabled || (value !== null && value !== undefined && value >= resolvedMax),
  );
  const decrementDisabled = $derived(
    resolvedDisabled || (value !== null && value !== undefined && value <= resolvedMin),
  );

  const showHiddenInput = $derived(
    typeof name === 'string' && name.length > 0 && !resolvedDisabled,
  );

  // Compose stepper labels with the field's label (when present) and the
  // current step magnitude. Screen-reader users navigating between multiple
  // number fields then hear distinguishable, magnitude-aware names.
  const stepperLabelSuffix = $derived(
    label ? ` ${label} by ${incrementStep}` : ` by ${incrementStep}`,
  );

  const attachInput = attachInputNode(
    () => inputAttachment,
    (node) => {
      inputElement = node;
    },
  );
</script>

{#snippet steppers()}
  <span class="cinder-number-input__steppers">
    <button
      type="button"
      class="cinder-number-input__stepper cinder-number-input__stepper--increment"
      aria-label={`Increment${stepperLabelSuffix}`}
      disabled={incrementDisabled}
      tabindex="-1"
      onclick={() => stepController.stepBy('increment')}
    >
      <ChevronUp class="cinder-icon-sm" aria-hidden="true" />
    </button>
    <button
      type="button"
      class="cinder-number-input__stepper cinder-number-input__stepper--decrement"
      aria-label={`Decrement${stepperLabelSuffix}`}
      disabled={decrementDisabled}
      tabindex="-1"
      onclick={() => stepController.stepBy('decrement')}
    >
      <ChevronDown class="cinder-icon-sm" aria-hidden="true" />
    </button>
  </span>
{/snippet}

{#snippet trailingContent()}
  <!-- The text area is only as wide as its digits, so the unit and the slack after it (this span
       fills it) take the press for the field: the whole face left of the steppers focuses it. -->
  {#if adornment}<span
      class="cinder-number-input__adornment"
      role="presentation"
      onpointerdown={focusFromAdornment}
      >{#if typeof adornment === 'string'}{adornment}{:else}{@render adornment()}{/if}</span
    >{/if}
  {@render steppers()}
{/snippet}

<!-- The placeholder's words are on the wrapper as well, where CSS can read them: a parent that
     sizes the number to its content (DurationField) measures the slot's floor from them. -->
<div
  data-cinder-adopt={fieldKey}
  class={classNames('cinder-input-field cinder-number-input-field', className)}
  data-cinder-full-width
  data-cinder-placeholder-text={rest.placeholder ? rest.placeholder : undefined}
>
  <Input
    {id}
    value={displayValue}
    {...label === undefined ? {} : { label }}
    {...description === undefined ? {} : { description }}
    {...error === undefined ? {} : { error }}
    {...size === undefined ? {} : { size }}
    disabled={resolvedDisabled}
    required={resolvedRequired}
    class="cinder-number-input__input"
    groupClassName="cinder-number-input"
    {...quietBorder === undefined ? {} : { quietBorder }}
    {...rest}
    name={hasMounted ? undefined : name}
    {...{ 'data-cinder-takes-early-input': reports ? '' : undefined }}
    type="text"
    role="spinbutton"
    inputmode={min !== undefined && min < 0 ? 'text' : 'decimal'}
    inputAttachment={attachInput}
    {...units === undefined || units.length === 0
      ? { trailing: trailingContent, trailingInteractive: true }
      : {
          units,
          ...(unitLabel === undefined ? {} : { unitLabel }),
          ...(onUnitChange === undefined ? {} : { onUnitChange }),
        }}
    bind:unit
    aria-invalid={resolvedAriaInvalid}
    aria-describedby={[consumerDescribedBy, internalErrorId].filter(Boolean).join(' ') || undefined}
    aria-valuenow={resolvedAriaValueNow}
    aria-valuemin={resolvedAriaValueMin}
    aria-valuemax={resolvedAriaValueMax}
    oninput={onInput}
    onfocus={onFocus}
    onblur={onBlur}
    onkeydown={onKeyDown}
  />

  {#if showHiddenInput}
    <input
      type="hidden"
      name={hasMounted ? name : undefined}
      value={value === null || value === undefined ? '' : String(value)}
    />
  {/if}

  {#if internalErrorMessage}
    <p id={internalErrorId} class="cinder-input-field__error" aria-live="polite">
      {internalErrorMessage}
    </p>
  {/if}
</div>
