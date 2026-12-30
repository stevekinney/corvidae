<script lang="ts" module>
  export type { InputProps, InputType, InputUnit, InputVariant } from './input.types.ts';
</script>

<script lang="ts">
  import type { InputProps } from './input.types.ts';

  import { onMount, tick, untrack } from 'svelte';

  import { resolveFieldControl } from '@lostgradient/foundation/_internal/field-control.ts';
  import { getFormFieldContext } from '@lostgradient/foundation/_internal/form-field-context.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import { commitValue } from '@lostgradient/foundation/utilities/value-change.ts';
  import FormFieldFrame from '@lostgradient/foundation/_internal/form-field-frame.svelte';
  import '@lostgradient/foundation/components/_field-chevron.css';
  import '@lostgradient/foundation/components/_input-frame.css';
  import '@lostgradient/form-field/components/form-field/form-field.css';
  import './input.css';

  let {
    id,
    value = $bindable(''),
    onValueChangeRequest,
    onValueChange,
    label,
    labelVisible = true,
    description,
    descriptionAction,
    error,
    disabled,
    required,
    optional = false,
    type = 'text',
    variant = 'default',
    appearance,
    quietBorder = false,
    size = 'md',
    inputAttachment,
    units,
    unit = $bindable(),
    unitLabel,
    onUnitChange,
    groupClassName,
    class: className,
    leading,
    trailing,
    leadingInteractive = false,
    trailingInteractive = false,
    'aria-describedby': consumerDescribedBy,
    'aria-invalid': consumerInvalid,
    oninput: consumerOninput,
    ...rest
  }: InputProps = $props();

  const context = getFormFieldContext();

  $effect(() => {
    if (context && context.controlId !== id) {
      devWarn(
        `[cinder/Input] id mismatch: Input id="${id}" but wrapping FormField expects controlId="${context.controlId}". Set the same id on both.`,
      );
    }
  });

  // A field with only a placeholder loses its name once typed into, so the dev build says so
  // when a placeholder is the only thing naming it: no label, no wrapping FormField, no
  // aria-label, no aria-labelledby. A field without a placeholder is left alone, because a
  // SettingRow or a surrounding fieldset may name it from outside.
  const isNamedByPlaceholderOnly = $derived(
    !!rest.placeholder &&
      !label &&
      !context &&
      !(rest['aria-label'] as string | undefined) &&
      !(rest['aria-labelledby'] as string | undefined),
  );

  $effect(() => {
    if (isNamedByPlaceholderOnly) {
      devWarn(
        `[cinder/Input] id="${id}" has a placeholder but no accessible name. Provide a label, aria-label, aria-labelledby, or wrap it in a FormField; a placeholder is not a name.`,
      );
    }
  });

  const field = $derived(
    resolveFieldControl({
      id,
      generatedId: id,
      context,
      hasDescription: !!description,
      hasError: !!error,
      localIdNamespace: 'input',
      consumerDescribedBy,
      consumerInvalid,
      required,
      disabled,
    }),
  );
  const describedBy = $derived(field.describedBy);
  const resolvedAriaInvalid = $derived(field.ariaInvalid);
  const resolvedRequired = $derived(field.required);
  const resolvedDisabled = $derived(field.disabled);

  const isNativeDateInput = $derived(type === 'date');
  // A served date with a part taken out before the script. Hydration drops a served `value` unless
  // told of a `defaultValue`, and dropping it, or writing the blank value back, costs Firefox the
  // other parts. Setting the same default again costs nothing.
  const heldDefault = untrack(() => {
    // Asked of the tag and not of `instanceof`: a server may have a `document` and no element classes.
    const element = typeof document === 'undefined' ? null : document.getElementById(id);
    const served = element?.localName === 'input' ? (element as HTMLInputElement) : null;
    return served?.type === 'date' && served.validity.badInput && served.defaultValue !== ''
      ? served.defaultValue
      : undefined;
  });
  // A blank date gets no `value` at all. Writing one, or removing a served `value=""` as hydration
  // does, throws away the segments of a date half typed, which has no value of its own to restore.
  const valueAttribute = $derived({
    ...(isNativeDateInput && !value ? {} : { value }),
    ...(heldDefault === undefined ? {} : { defaultValue: heldDefault }),
  });
  const hasUnits = $derived(units !== undefined && units.length > 0);
  const rendersNativeDateIcon = $derived(isNativeDateInput && !trailing && !hasUnits);
  const hasTrailing = $derived(!!trailing || hasUnits || isNativeDateInput);
  const hasGroupWrapper = $derived(!!leading || hasTrailing);
  const isInvalid = $derived(resolvedAriaInvalid === 'true');
  const groupModifiers = $derived(
    classNames(
      leading && 'cinder-input-group--leading',
      hasTrailing && 'cinder-input-group--trailing',
      rendersNativeDateIcon && 'cinder-input-group--native-date',
      resolvedDisabled && 'cinder-input-group--disabled',
      isInvalid && 'cinder-input-group--invalid',
      appearance === 'filled' && 'cinder-input-group--filled',
      appearance === 'outlined' && 'cinder-input-group--outlined',
      quietBorder && 'cinder-input-group--quiet-border',
    ),
  );
  // One class string for the control wrapper in both of its states. The
  // wrapper itself is always rendered — via `controlClass` on FormFieldFrame's
  // own `.cinder-form-field__control` div (see the `{#if context}` block
  // below), so the two states differ only by class, never by a wrapper
  // switching in or out.
  const hostClass = $derived(
    hasGroupWrapper
      ? classNames('cinder-input-group', groupClassName, groupModifiers)
      : 'cinder-input-host',
  );
  let inputNode: HTMLInputElement | undefined = $state();
  let unitNode: HTMLSelectElement | undefined = $state();
  /** What a form reset returns the unit to: the one the field was first drawn with. */
  const initialUnit = untrack(() => unit);
  let resetSyncTimeout: ReturnType<typeof setTimeout> | undefined;

  function syncValueAfterFormReset(): void {
    if (resetSyncTimeout !== undefined) clearTimeout(resetSyncTimeout);
    resetSyncTimeout = setTimeout(() => {
      resetSyncTimeout = undefined;
      if (inputNode) value = inputNode.value;
      if (unitNode) {
        unit = initialUnit;
        // The browser moved the menu to its first option, which `unit` may not have changed from.
        unitNode.value = initialUnit ?? '';
      }
    }, 0);
  }

  $effect(() => {
    const form = inputNode?.form;
    if (!form) return;

    form.addEventListener('reset', syncValueAfterFormReset);
    return () => {
      form.removeEventListener('reset', syncValueAfterFormReset);
      if (resetSyncTimeout !== undefined) {
        clearTimeout(resetSyncTimeout);
        resetSyncTimeout = undefined;
      }
    };
  });

  // A whole date typed into the server's blank field before the script ran is on screen and nowhere
  // else: it is reported as typing it would be. Asked a tick after mount, so a form that enters the
  // answers itself has done so, and it is not said twice.
  async function reportEarlyDate(): Promise<void> {
    await tick();
    if (inputNode?.isConnected && !value && inputNode.value !== '') {
      inputNode.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }
  onMount(() => {
    if (isNativeDateInput) void reportEarlyDate();
  });

  function handleInput(event: Event): void {
    const target = event.currentTarget as HTMLInputElement;
    // A date control can hold unfinished segments while its string value is empty.
    // Writing an empty value back would clear those segments and mask the invalid edit.
    if (isNativeDateInput && target.validity.badInput) {
      consumerOninput?.(event as Parameters<NonNullable<InputProps['oninput']>>[0]);
      return;
    }
    const committed = commitValue(
      target.value,
      onValueChangeRequest,
      (next) => {
        value = next;
      },
      onValueChange,
    );
    if (!isNativeDateInput || target.value !== committed) target.value = committed;
    consumerOninput?.(event as Parameters<NonNullable<InputProps['oninput']>>[0]);
  }
</script>

{#snippet calendarIcon()}
  <svg
    aria-hidden="true"
    xmlns="http://www.w3.org/2000/svg"
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>
    <line x1="16" y1="2" x2="16" y2="6"></line>
    <line x1="8" y1="2" x2="8" y2="6"></line>
    <line x1="3" y1="10" x2="21" y2="10"></line>
  </svg>
{/snippet}

{#snippet inputElement()}
  <input
    bind:this={inputNode}
    {@attach inputAttachment}
    {id}
    {type}
    autocapitalize={type === 'email' ? 'none' : undefined}
    spellcheck={type === 'email' ? false : undefined}
    autocomplete={type === 'email' ? 'email' : undefined}
    {...rest}
    disabled={resolvedDisabled}
    required={resolvedRequired}
    {...valueAttribute}
    oninput={handleInput}
    class={classNames('cinder-input', className)}
    data-cinder-full-width
    data-cinder-variant={variant}
    data-cinder-size={size}
    data-cinder-appearance={appearance}
    data-cinder-quiet-border={quietBorder || undefined}
    data-cinder-native-date={rendersNativeDateIcon ? '' : undefined}
    aria-invalid={resolvedAriaInvalid}
    aria-describedby={describedBy}
  />
{/snippet}

{#snippet leadingAdornment()}
  {#if leading}
    <span
      class={classNames('cinder-input-group__leading', !leadingInteractive && 'cinder-_truncate')}
      aria-hidden={leadingInteractive ? undefined : 'true'}>{@render leading()}</span
    >
  {/if}
{/snippet}
{#snippet trailingAdornment()}
  {#if hasUnits}
    <span class="cinder-input-group__trailing cinder-input-group__units">
      <select
        bind:this={unitNode}
        id={`${id}-unit`}
        class="cinder-input-group__unit"
        aria-label={unitLabel ?? (label === undefined ? 'Unit' : `${label} unit`)}
        disabled={resolvedDisabled || rest.readonly === true}
        value={unit}
        onchange={(event) => {
          unit = event.currentTarget.value;
          onUnitChange?.(unit);
        }}
      >
        {#each units ?? [] as option (option.value)}
          <option value={option.value}>{option.label ?? option.value}</option>
        {/each}
      </select>
      <span class="cinder-_field-chevron cinder-input-group__unit-chevron" aria-hidden="true"
      ></span>
    </span>
  {:else if trailing}
    <span
      class={classNames('cinder-input-group__trailing', !trailingInteractive && 'cinder-_truncate')}
      aria-hidden={trailingInteractive ? undefined : 'true'}>{@render trailing()}</span
    >
  {:else if rendersNativeDateIcon}
    <span
      class="cinder-input-group__trailing cinder-input-group__date-icon cinder-_truncate"
      aria-hidden="true">{@render calendarIcon()}</span
    >
  {/if}
{/snippet}

{#if context}
  <!-- Always render the nested frame here, even when label/description/error
       are all unset — collapsing what used to be a second `{#if}` arm switch
       between this frame and rendering the control snippet bare. Switching
       arms as those props became truthy destroyed and recreated the native
       <input> (same failure mode CIN-500 fixed one level up, for the
       leading/trailing wrapper). label/description/error are simply
       absent/undefined on the frame when unset, so there is exactly one code
       path for the context-truthy case. See CIN-511. -->
  <FormFieldFrame
    {id}
    label={context.labelId ? undefined : label}
    {labelVisible}
    {description}
    {descriptionAction}
    {error}
    required={resolvedRequired}
    {optional}
    disabled={resolvedDisabled}
    class="cinder-input-field"
    data-cinder-variant={variant}
    fullWidth
    descriptionClass="cinder-input-field__description"
    errorClass="cinder-input-field__error"
    errorBeforeDescription
    descriptionId={field.ownDescriptionId}
    errorId={field.ownErrorId}
    control={inputElement}
    controlClass={hostClass}
    controlLeading={!!leading}
    controlTrailing={hasTrailing}
    controlNativeDate={rendersNativeDateIcon}
    controlDisabled={resolvedDisabled}
    controlInvalid={isInvalid}
    before={leadingAdornment}
    after={trailingAdornment}
  />
{:else}
  <FormFieldFrame
    {id}
    {label}
    {labelVisible}
    {description}
    {descriptionAction}
    {error}
    required={required ?? false}
    {optional}
    disabled={disabled ?? false}
    class="cinder-input-field"
    data-cinder-variant={variant}
    fullWidth
    descriptionClass="cinder-input-field__description"
    errorClass="cinder-input-field__error"
    errorBeforeDescription
    control={inputElement}
    controlClass={hostClass}
    controlLeading={!!leading}
    controlTrailing={hasTrailing}
    controlNativeDate={rendersNativeDateIcon}
    controlDisabled={resolvedDisabled}
    controlInvalid={isInvalid}
    before={leadingAdornment}
    after={trailingAdornment}
  />
{/if}
