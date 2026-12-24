<script lang="ts" module>
  export type { PinInputMode, PinInputProps } from './pin-input.types.ts';
</script>

<script lang="ts">
  import { untrack } from 'svelte';

  import RequiredMarker from '@lostgradient/foundation/_internal/required-marker.svelte';
  import type { PinInputProps } from './pin-input.types.ts';

  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';

  import {
    ariaInvalid,
    composeDescribedBy,
    describeId,
    errorId as buildErrorId,
  } from '@lostgradient/foundation/_internal/field-control.ts';
  import { getFormFieldContext } from '@lostgradient/foundation/_internal/form-field-context.ts';
  import {
    UNHYDRATED_ATTRIBUTE,
    unhydratedElement,
  } from '@lostgradient/foundation/_internal/unhydrated-element.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import './pin-input.css';

  let {
    id,
    value = $bindable(''),
    length = 6,
    mode = 'numeric',
    masked = false,
    label,
    labelVisible = true,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    description,
    error,
    disabled,
    required,
    name,
    autocomplete = 'one-time-code',
    class: className,
    onValueChange,
  }: PinInputProps = $props();

  const context = getFormFieldContext();

  /** Normalize `length` to an integer in `[1, 12]`, defaulting to 6 on bad input. */
  const normalizedLength = $derived.by(() => {
    if (!Number.isFinite(length)) return 6;
    const truncated = Math.trunc(length);
    if (truncated < 1) return 1;
    if (truncated > 12) return 12;
    return truncated;
  });

  function isAllowedChar(character: string): boolean {
    if (mode === 'numeric') return /^[0-9]$/.test(character);
    return /^[A-Za-z0-9]$/.test(character);
  }

  function filterValue(input: string): string {
    let out = '';
    for (const character of input) {
      if (isAllowedChar(character)) out += character;
      if (out.length >= normalizedLength) break;
    }
    return out;
  }

  // What the input shows and submits: always filtered and truncated, without writing the
  // normalized form back to the bound prop.
  const normalizedValue = $derived(filterValue(value ?? ''));
  const cells = $derived(Array.from({ length: normalizedLength }, (_, index) => index));

  const groupLabelId = $derived(label ? `${id}-label` : undefined);
  const defaultDescriptionId = $derived(describeId(id, !!description));
  const defaultErrorId = $derived(buildErrorId(id, !!error));
  const ownDescriptionId = $derived(
    description && defaultDescriptionId === context?.descriptionId
      ? `${id}-pin-description`
      : defaultDescriptionId,
  );
  const ownErrorId = $derived(
    error && defaultErrorId === context?.errorId ? `${id}-pin-error` : defaultErrorId,
  );
  const describedBy = $derived(
    composeDescribedBy(ownDescriptionId, ownErrorId, context?.describedBy),
  );
  const resolvedAriaInvalid = $derived(error ? ariaInvalid(true) : context?.invalid);
  const resolvedRequired = $derived(required ?? context?.required ?? false);
  const resolvedDisabled = $derived(disabled ?? context?.disabled ?? false);

  const resolvedGroupLabelledBy = $derived.by(() => {
    const ids: string[] = [];
    if (groupLabelId) ids.push(groupLabelId);
    else if (context?.labelId) ids.push(context.labelId);
    else if (ariaLabelledBy) ids.push(ariaLabelledBy);
    if (ids.length === 0) return undefined;
    return ids.join(' ');
  });

  const groupAriaLabel = $derived(
    !resolvedGroupLabelledBy && !ariaLabelledBy ? ariaLabel : undefined,
  );

  const hasGroupAccessibleName = $derived(
    !!label || !!context?.labelId || !!ariaLabelledBy || !!ariaLabel,
  );

  $effect(() => {
    if (!hasGroupAccessibleName) {
      devWarn(
        `[cinder/PinInput] No accessible name source for id="${id}". Provide a label, aria-label, aria-labelledby, or wrap in a FormField.`,
      );
    }
  });

  // The cell the caret is in, while the mounted input has focus.
  let activeIndex = $state<number | null>(null);
  // False in server HTML and until mount.
  let mounted = $state(false);
  // Read before the template writes the input's value over what a person typed into server HTML.
  const typedBeforeHydration = untrack(() => unhydratedElement(id, 'input')?.value);

  function commit(next: string): void {
    if (next !== value) value = next;
    onValueChange?.(next);
  }

  $effect(() => {
    mounted = true;
    if (typedBeforeHydration === undefined) return;
    untrack(() => {
      const next = filterValue(typedBeforeHydration);
      if (next !== normalizedValue) commit(next);
    });
  });

  function readCaret(input: HTMLInputElement): void {
    activeIndex = Math.min(input.selectionStart ?? input.value.length, normalizedLength - 1);
  }

  /** Writes a filtered code into the input, puts the caret at `caret` and commits it. */
  function write(input: HTMLInputElement, next: string, caret: number): void {
    if (input.value !== next) {
      input.value = next;
      input.setSelectionRange(caret, caret);
    }
    if (next !== normalizedValue) commit(next);
    readCaret(input);
  }

  function handleInput(event: Event & { currentTarget: HTMLInputElement }): void {
    const input = event.currentTarget;
    const raw = input.value;
    const caret = filterValue(raw.slice(0, input.selectionStart ?? raw.length)).length;
    write(input, filterValue(raw), caret);
  }

  // A full code takes no more characters, so typing inside it replaces the character at the caret.
  function handleBeforeInput(event: InputEvent & { currentTarget: HTMLInputElement }): void {
    const input = event.currentTarget;
    const start = input.selectionStart;
    if (!event.inputType.startsWith('insert') || start === null) return;
    // A character the code refuses changes nothing: no digit is selected for it to replace.
    // Composed text cannot be cancelled, so a full input is left to refuse it itself.
    if (event.data !== null && filterValue(event.data) === '') {
      event.preventDefault();
      return;
    }
    if (start !== input.selectionEnd || input.value.length < normalizedLength) return;
    if (start < normalizedLength) input.setSelectionRange(start, start + 1);
  }

  // Filtered before `maxlength` can cut it, so "123-456" pastes as the whole code.
  function handlePaste(event: ClipboardEvent & { currentTarget: HTMLInputElement }): void {
    const inserted = filterValue(event.clipboardData?.getData('text') ?? '');
    if (inserted.length === 0) return;
    event.preventDefault();
    const input = event.currentTarget;
    const start = input.selectionStart ?? input.value.length;
    const rest = Math.max(input.selectionEnd ?? start, start + inserted.length);
    const next = filterValue(input.value.slice(0, start) + inserted + input.value.slice(rest));
    write(input, next, Math.min(start + inserted.length, next.length));
  }

  const inputType = $derived(masked ? 'password' : mode === 'numeric' ? 'tel' : 'text');
  const inputModeHint = $derived<'numeric' | 'text'>(mode === 'numeric' ? 'numeric' : 'text');
</script>

<div
  class={classNames('cinder-pin-input-field', className)}
  data-cinder-disabled={resolvedDisabled || undefined}
>
  {#if label}
    <label
      id={groupLabelId}
      for={id}
      class={classNames('cinder-pin-input-field__label', !labelVisible && 'cinder-sr-only')}
      data-disabled={resolvedDisabled || undefined}
    >
      {label}
      {#if resolvedRequired}
        <RequiredMarker />
      {/if}
    </label>
  {/if}

  <!--
    aria-invalid on the role="group" wrapper is a deliberate, tested signal with the visible
    error referenced via aria-describedby. ARIA does not list aria-invalid for role=group, so
    the lint rule is a false positive for this documented tradeoff.
  -->
  <!-- svelte-ignore a11y_role_supports_aria_props -->
  <div
    class="cinder-pin-input"
    role="group"
    aria-labelledby={resolvedGroupLabelledBy}
    aria-label={groupAriaLabel}
    aria-describedby={describedBy}
    aria-invalid={resolvedAriaInvalid}
    aria-disabled={resolvedDisabled || undefined}
    data-cinder-length={normalizedLength}
    data-cinder-caret={activeIndex === null ? undefined : ''}
  >
    <!-- The cells are drawn behind the input and hold nothing: the input's own characters land on
         them, so the code reads the same with no script. -->
    <div class="cinder-pin-input__cells" aria-hidden="true">
      {#each cells as index (index)}
        <span
          class="cinder-pin-input__segment"
          data-cinder-pin-segment={index}
          data-cinder-active={activeIndex === index || undefined}
          data-cinder-disabled={resolvedDisabled || undefined}
        ></span>
      {/each}
    </div>
    <div class="cinder-pin-input__entry">
      <input
        {id}
        {name}
        class="cinder-pin-input__input"
        type={inputType}
        inputmode={inputModeHint}
        {autocomplete}
        autocapitalize="none"
        spellcheck="false"
        maxlength={normalizedLength}
        value={normalizedValue}
        disabled={resolvedDisabled}
        required={resolvedRequired}
        pattern={resolvedRequired ? `.{${normalizedLength}}` : undefined}
        aria-labelledby={resolvedGroupLabelledBy}
        aria-label={resolvedGroupLabelledBy ? undefined : (ariaLabel ?? 'Code')}
        aria-describedby={describedBy}
        aria-invalid={resolvedAriaInvalid}
        aria-required={resolvedRequired || undefined}
        {...{ [UNHYDRATED_ATTRIBUTE]: mounted ? undefined : '' }}
        oninput={handleInput}
        onbeforeinput={handleBeforeInput}
        onpaste={handlePaste}
        onfocus={(event) => readCaret(event.currentTarget)}
        onclick={(event) => readCaret(event.currentTarget)}
        onkeyup={(event) => readCaret(event.currentTarget)}
        onselect={(event) => readCaret(event.currentTarget)}
        onblur={() => (activeIndex = null)}
      />
    </div>
  </div>

  {#if description}
    <p id={ownDescriptionId} class="cinder-pin-input-field__description">
      {description}
    </p>
  {/if}

  {#if error}
    <p id={ownErrorId} class="cinder-pin-input-field__error" aria-live="polite" aria-atomic="true">
      {error}
    </p>
  {/if}
</div>
