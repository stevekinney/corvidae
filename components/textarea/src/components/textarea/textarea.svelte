<script lang="ts" module>
  export type { TextareaProps, TextareaVariant } from './textarea.types.ts';
</script>

<script lang="ts">
  import type { TextareaProps } from './textarea.types.ts';
  import { resolveFieldControl } from '@lostgradient/foundation/_internal/field-control.ts';
  import { getFormFieldContext } from '@lostgradient/foundation/_internal/form-field-context.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { resolveMaximumLength } from '../textarea-count.ts';
  import FormFieldFrame from '@lostgradient/foundation/_internal/form-field-frame.svelte';
  import '@lostgradient/foundation/components/_input-frame.css';
  import '@lostgradient/form-field/components/form-field/form-field.css';
  import './textarea.css';

  let {
    id,
    value = $bindable(''),
    onValueChange,
    label,
    description,
    error,
    rows = 4,
    disabled,
    required,
    optional = false,
    class: customClassName,
    variant = 'default',
    appearance,
    size = 'md',
    maxlength,
    countVisible = false,
    'aria-describedby': consumerDescribedBy,
    'aria-invalid': consumerInvalid,
    oninput: consumerOninput,
    ...rest
  }: TextareaProps = $props();

  const context = getFormFieldContext();
  const maximumLength = $derived(resolveMaximumLength(maxlength));
  const countId = $derived(countVisible && maximumLength !== undefined ? `${id}-count` : undefined);
  const currentCount = $derived(value?.length ?? 0);
  const ownRequired = $derived(required ?? undefined);
  const field = $derived(
    resolveFieldControl({
      id,
      generatedId: id,
      context,
      hasDescription: !!description,
      hasError: !!error,
      localIdNamespace: 'textarea',
      consumerDescribedBy,
      consumerInvalid,
      additionalDescribedBy: [countId],
      required: ownRequired,
      disabled,
    }),
  );

  // `bind:value` has already written the value, on its own listener. This one runs only for typing,
  // so a form reset, which `bind:value` follows too, reports no change.
  const handleInput: NonNullable<TextareaProps['oninput']> = (event) => {
    onValueChange?.(event.currentTarget.value);
    consumerOninput?.(event);
  };
</script>

{#snippet textareaControl()}
  <textarea
    {id}
    {rows}
    disabled={field.disabled}
    required={field.required}
    {maxlength}
    class={classNames('cinder-_input-frame', 'cinder-textarea', customClassName)}
    data-cinder-variant={variant}
    data-cinder-size={size}
    data-cinder-appearance={appearance}
    aria-invalid={field.ariaInvalid}
    aria-describedby={field.describedBy}
    bind:value
    oninput={handleInput}
    {...rest}></textarea>
{/snippet}

{#snippet counter()}
  {#if countId}
    <output
      id={countId}
      for={id}
      class="cinder-textarea-count"
      aria-live="polite"
      aria-atomic="true"
    >
      {currentCount}/{maximumLength}
    </output>
  {/if}
{/snippet}

<!-- `message` is passed unconditionally (the snippet guards its own content
     with `{#if countId}`) rather than `countId ? counter : undefined` —
     Svelte 5 does not reliably re-toggle a child's `{#if messageProp}` when a
     snippet-typed prop's presence itself (not just content read inside the
     snippet) changes reactively across renders. -->
{#if context}
  {#if label || description || error || countId}
    <FormFieldFrame
      id={field.id}
      label={context.labelId ? undefined : label}
      {description}
      {error}
      required={field.required}
      {optional}
      disabled={field.disabled}
      class="cinder-textarea-field"
      data-cinder-variant={variant}
      labelClass="cinder-textarea-label"
      descriptionClass="cinder-textarea-description"
      errorClass="cinder-textarea-error"
      descriptionId={field.ownDescriptionId}
      errorId={field.ownErrorId}
      control={textareaControl}
      message={counter}
    />
  {:else}
    {@render textareaControl()}
  {/if}
{:else}
  <FormFieldFrame
    id={field.id}
    {label}
    {description}
    {error}
    required={field.required}
    {optional}
    disabled={field.disabled}
    class="cinder-textarea-field"
    data-cinder-variant={variant}
    labelClass="cinder-textarea-label"
    descriptionClass="cinder-textarea-description"
    errorClass="cinder-textarea-error"
    control={textareaControl}
    message={counter}
  />
{/if}
