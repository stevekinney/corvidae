<script lang="ts" generics="T extends string = string">
  import type { Attachment } from 'svelte/attachments';
  import { SvelteSet } from 'svelte/reactivity';

  import type { SelectProps } from './select.types.ts';
  import { CONTROL_SIZE_NAMES } from '@lostgradient/foundation/_internal/control-size-names.ts';
  import { resolveFieldControl } from '@lostgradient/foundation/_internal/field-control.ts';
  import { getFormFieldContext } from '@lostgradient/foundation/_internal/form-field-context.ts';
  import {
    getStaleRegionContext,
    isStaleInert,
    mergeDescribedBy,
  } from '@lostgradient/foundation/_internal/stale-region-context.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import { commitValue } from '@lostgradient/foundation/utilities/value-change.ts';
  import FormFieldFrame from '@lostgradient/foundation/_internal/form-field-frame.svelte';
  import type SelectListboxComponent from './select-listbox.svelte';
  import '@lostgradient/foundation/components/_input-frame.css';
  import '@lostgradient/foundation/components/_field-chevron.css';

  let {
    id,
    value = $bindable(),
    options = [],
    label,
    labelVisible = true,
    description,
    error,
    required,
    disabled,
    size = 'md',
    variant = 'default',
    width = 'fill',
    appearance,
    quietBorder = false,
    tone = 'default',
    flush = false,
    SelectListbox,
    placeholder,
    valuePrefix,
    leading,
    groups,
    footer,
    readonly = false,
    mutating = false,
    loading = false,
    onValueChange,
    onValueChangeRequest,
    sheetBelow,
    name,
    onchange: consumerOnChange,
    onmousedown: consumerOnMouseDown,
    onkeydown: consumerOnKeyDown,
    class: className,
    'aria-describedby': consumerDescribedBy,
    'aria-invalid': consumerInvalid,
    ...rest
  }: Omit<SelectProps<T>, 'presentation'> & {
    SelectListbox?: typeof SelectListboxComponent | undefined;
  } = $props();

  const generatedId = $props.id();
  const context = getFormFieldContext();
  // A select that changes something (`mutating`) under a stale `<StaleRegion>` is inert but still
  // focusable: it cannot be opened or changed, carries `aria-disabled`, and is described by the
  // region's reason. It returns by itself when the region stops being stale.
  const staleRegion = getStaleRegionContext();
  const staleInert = $derived(isStaleInert(staleRegion, mutating));
  const blocked = $derived(readonly || staleInert);
  // The density default (filled under comfortable density) reaches only the bordered select. A
  // ghost select has no fill at all and ignores `appearance`; an inline one is outlined unless
  // the caller asks for `filled`.
  const resolvedAppearance = $derived(
    variant === 'ghost'
      ? 'outlined'
      : (appearance ?? (variant === 'inline' ? 'outlined' : undefined)),
  );
  const field = $derived(
    resolveFieldControl({
      id,
      generatedId,
      context,
      hasDescription: !!description,
      hasError: !!error,
      localIdNamespace: 'select',
      consumerDescribedBy: mergeDescribedBy(
        consumerDescribedBy,
        staleInert ? staleRegion?.reasonId : undefined,
      ),
      consumerInvalid,
      required,
      disabled,
    }),
  );

  // A loading select is disabled until its options arrive, and says why with a spinner.
  const controlDisabled = $derived(field.disabled || loading);

  const stableLocalErrorId = $derived(
    context?.errorId === `${field.id}-error` ? `${field.id}-select-error` : `${field.id}-error`,
  );

  // Options may arrive in stages. Remember each concrete invalid value so a reactive parent does
  // not get the same diagnostic on every unrelated update, while a different invalid value still
  // identifies the value that needs correction.
  const warnedInvalidValues = new SvelteSet<T>();

  // `devWarn` is dead-code-eliminated from production builds (gated on DEV from
  // esm-env), so the previous `typeof window` guard was redundant for the prod path.
  // It runs inside this $effect, which is client-only, so SSR is not a concern here.
  // The effect remains because `options` can change reactively (e.g. async load).
  // A native select can draw no pseudo-element, so on a coarse pointer the span around it draws the
  // 44px hit area (select.css). A press that stays on the span, outside the drawn select, opens its
  // list here. Chromium retargets a tap there onto the select, which then opens itself. An engine
  // without `showPicker` on a select (Safari) only gets the focus from this handler.
  const openFromHitArea: Attachment<HTMLElement> = (control) => {
    const open = (event: MouseEvent): void => {
      const select = control.querySelector('select');
      // `:disabled`, not `.disabled`: a disabled fieldset disables the select too, and
      // `showPicker` throws on a disabled one.
      if (event.target !== control || !select || select.matches(':disabled')) return;
      event.preventDefault();
      select.focus();
      if (!blocked) select.showPicker?.();
    };
    control.addEventListener('click', open);
    return () => control.removeEventListener('click', open);
  };

  // A native select has no `readonly`: block the picker from opening (pointer and keyboard)
  // and put the value back if anything still changes it. Tab and the other keys stay free.
  function blockWhenReadonly(event: MouseEvent & { currentTarget: HTMLSelectElement }): void {
    if (blocked) event.preventDefault();
    else (consumerOnMouseDown as ((event: MouseEvent) => void) | undefined)?.(event);
  }
  function blockKeyWhenReadonly(event: KeyboardEvent & { currentTarget: HTMLSelectElement }): void {
    if (blocked && event.key !== 'Tab') event.preventDefault();
    else (consumerOnKeyDown as ((event: KeyboardEvent) => void) | undefined)?.(event);
  }
  function handleNativeChange(event: Event & { currentTarget: HTMLSelectElement }): void {
    const element = event.currentTarget;
    // The request hook may refuse or replace the pick. The element is put back to what was
    // committed, so a refused choice never stays on screen.
    commitValue(
      element.value as T,
      onValueChangeRequest,
      (next) => {
        value = next;
        if (element.value !== next) element.value = next ?? '';
      },
      onValueChange,
      { value },
    );
    (consumerOnChange as ((event: Event) => void) | undefined)?.(event);
  }

  const hasPlaceholder = $derived(placeholder !== undefined && placeholder !== '');

  $effect(() => {
    if (options.length === 0) {
      if (!loading) {
        devWarn('[cinder/Select] options is empty — pass at least one option.');
      }
    } else if (
      value !== undefined &&
      value !== '' &&
      !options.some((option) => option.value === value) &&
      !warnedInvalidValues.has(value)
    ) {
      warnedInvalidValues.add(value);
      devWarn(
        `[cinder/Select] value ${JSON.stringify(value)} does not match any option — pass a value from options or omit it.`,
      );
    }
  });
</script>

{#snippet selectControl()}
  {#if SelectListbox}
    <SelectListbox
      id={field.id}
      bind:value
      {options}
      {groups}
      {leading}
      {footer}
      {placeholder}
      {valuePrefix}
      {size}
      {variant}
      {width}
      appearance={resolvedAppearance}
      {quietBorder}
      disabled={controlDisabled}
      readonly={blocked}
      aria-busy={loading || undefined}
      aria-disabled={staleInert ? 'true' : undefined}
      required={field.required}
      name={name ?? undefined}
      describedBy={field.describedBy}
      invalid={field.ariaInvalid}
      labelledBy={label ? `${field.id}-label` : (context?.labelId ?? undefined)}
      sheetTitle={label}
      {sheetBelow}
      {onValueChange}
      {onValueChangeRequest}
      {...rest as Record<string, unknown>}
    />
  {:else}
    <span
      class="cinder-select-field__control"
      data-cinder-presentation="native"
      {@attach openFromHitArea}
    >
      {#if options.length === 0}
        <select
          id={field.id}
          class="cinder-_input-frame cinder-select select-size-{CONTROL_SIZE_NAMES[
            size
          ]} select-variant-{variant}"
          data-cinder-appearance={resolvedAppearance}
          data-cinder-quiet-border={quietBorder || undefined}
          disabled={controlDisabled}
          required={field.required}
          {name}
          aria-busy={loading || undefined}
          aria-readonly={readonly || undefined}
          aria-disabled={staleInert ? 'true' : undefined}
          onmousedown={blockWhenReadonly}
          onkeydown={blockKeyWhenReadonly}
          data-cinder-empty="true"
          {...rest}
          aria-describedby={field.describedBy}
          aria-invalid={field.ariaInvalid}
        >
          {#if hasPlaceholder}
            <option value="" disabled hidden selected>{placeholder}</option>
          {/if}
        </select>
      {:else}
        <select
          id={field.id}
          class="cinder-_input-frame cinder-select select-size-{CONTROL_SIZE_NAMES[
            size
          ]} select-variant-{variant}"
          data-cinder-appearance={resolvedAppearance}
          data-cinder-quiet-border={quietBorder || undefined}
          disabled={controlDisabled}
          required={field.required}
          {name}
          aria-busy={loading || undefined}
          aria-readonly={readonly || undefined}
          aria-disabled={staleInert ? 'true' : undefined}
          onmousedown={blockWhenReadonly}
          onkeydown={blockKeyWhenReadonly}
          value={hasPlaceholder ? (value ?? '') : value}
          onchange={handleNativeChange}
          {...rest}
          aria-describedby={field.describedBy}
          aria-invalid={field.ariaInvalid}
        >
          {#if hasPlaceholder}
            <!-- A native select cannot draw placeholder text, so it is a first option the person
                 cannot choose: it shows while nothing is selected and is not offered in the list. -->
            <option value="" disabled hidden selected={value === undefined || value === ''}
              >{placeholder}</option
            >
          {/if}
          {#each options as option (option.value)}
            <option value={option.value} disabled={option.disabled}>{option.label}</option>
          {/each}
        </select>
      {/if}
      <span class="cinder-_field-chevron cinder-select-field__chevron" aria-hidden="true"></span>
    </span>
  {/if}
{/snippet}

<!-- FormFieldFrame keeps the error node mounted by default so the live region
     is registered before text is injected; freshly-mounted aria-live nodes
     are not reliably announced by NVDA/JAWS. -->
<FormFieldFrame
  id={field.id}
  {label}
  {labelVisible}
  {description}
  {error}
  required={field.required}
  disabled={field.disabled}
  class={classNames('cinder-select-field', `select-variant-${variant}`, className)}
  data-cinder-tone={tone === 'default' ? undefined : tone}
  data-cinder-width={width}
  data-cinder-flush={flush && variant === 'ghost' ? '' : undefined}
  data-cinder-loading={loading ? '' : undefined}
  labelClass="cinder-select-field__label"
  descriptionClass="cinder-select-field__description"
  errorClass="cinder-select-field__error"
  descriptionId={field.ownDescriptionId}
  errorId={field.ownErrorId ?? stableLocalErrorId}
  control={selectControl}
/>
